"""ATProto OAuth adapter; the protocol library handles PKCE, PAR and DPoP."""

from contextvars import ContextVar
import base64
import hashlib
import secrets
from datetime import datetime, timedelta, timezone
from urllib.parse import urlencode

from atproto_oauth import OAuthClient
from atproto_oauth import client as protocol_client, metadata as protocol_metadata
from atproto_oauth.exceptions import OAuthStateError, OAuthTokenError
from atproto_oauth.metadata import discover_authserver_from_pds_async, fetch_authserver_metadata_async
from atproto_oauth.models import OAuthSession, OAuthState
from atproto_oauth.security import is_safe_url
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec

from .network import Resolver, public_client
from .storage import OAuthStore

COLLECTION = "io.github.12-last-but-not-least.publication"
SCOPE = f"atproto repo:{COLLECTION}?action=create&action=delete"
BLUESKY_ISSUER = "https://bsky.social"
refresh_did = ContextVar("refresh_did", default=None)

# Replace both network factory imports in pinned atproto-oauth 0.1.0. Its URL
# checks alone do not stop hostnames resolving to private addresses.
protocol_client.get_hardened_async_client = public_client
protocol_metadata.get_hardened_async_client = public_client


class ArchiveOAuthClient(OAuthClient):
    def __init__(self, **kwargs):
        super().__init__(**kwargs)
        self._id_resolver = Resolver()

    async def start_bluesky_authorization(self):
        metadata = await fetch_authserver_metadata_async(BLUESKY_ISSUER)
        if metadata.issuer != BLUESKY_ISSUER or not is_safe_url(metadata.authorization_endpoint):
            raise OAuthStateError("Invalid Bluesky authorization server")
        verifier, challenge = self._pkce.generate_pair()
        dpop_key = self._dpop.generate_keypair()
        state = secrets.token_urlsafe(32)
        request_uri, nonce = await self._send_par_request(
            authserver_meta=metadata, login_hint=None, pkce_challenge=challenge,
            dpop_key=dpop_key, state=state,
        )
        await self.state_store.save_state(OAuthState(
            state=state, pkce_verifier=verifier, redirect_uri=self.redirect_uri,
            scope=self.scope, authserver_iss=metadata.issuer, dpop_private_key=dpop_key,
            dpop_authserver_nonce=nonce,
        ))
        query = urlencode({"client_id": self.client_id, "request_uri": request_uri})
        return f"{metadata.authorization_endpoint}?{query}", state

    async def handle_callback(self, code, state, iss):
        saved = await self.state_store.get_state(state)
        if saved is None or saved.authserver_iss != iss:
            raise OAuthStateError("Invalid state or issuer")
        if saved.did is not None:
            # Finish handle-based sign-ins that were already in flight during deployment.
            return await super().handle_callback(code, state, iss)

        # The pinned SDK verifies the selected DID but builds the session from
        # the PDS and handle in state. Provider sign-in learns both at callback.
        await self.state_store.delete_state(state)
        token, nonce = await self._exchange_code_for_tokens(code=code, oauth_state=saved)
        if not protocol_client._scopes_are_equivalent(self.scope, token.scope):
            raise OAuthTokenError("Scope mismatch")
        identity = await self._id_resolver.did.resolve_atproto_data(token.sub, force_refresh=True)
        issuer = await discover_authserver_from_pds_async(identity.pds)
        if issuer.rstrip("/") != saved.authserver_iss:
            raise OAuthTokenError("Account hosting does not match the authorization server")
        expires_at = (datetime.now(timezone.utc) + timedelta(seconds=token.expires_in)
                      if token.expires_in is not None else None)
        session = OAuthSession(
            did=token.sub, handle=identity.handle, pds_url=identity.pds, authserver_iss=saved.authserver_iss,
            access_token=token.access_token, refresh_token=token.refresh_token or "",
            dpop_private_key=saved.dpop_private_key, dpop_authserver_nonce=nonce,
            scope=token.scope, expires_at=expires_at,
        )
        await self.session_store.save_session(session)
        return session

    # 0.1.0 validates the identity on callback; also bind refresh responses to
    # that identity before allowing the library to persist rotated credentials.
    async def _make_token_request(self, *args, **kwargs):
        params = kwargs.get("params", {})
        if "login_hint" in params and params["login_hint"] is None:
            # The pinned SDK always includes login_hint in its PAR payload.
            kwargs["params"] = {key: value for key, value in params.items() if key != "login_hint"}
        nonce, response = await super()._make_token_request(*args, **kwargs)
        if params.get("grant_type") == "refresh_token" and response.is_success:
            if response.json().get("sub") != refresh_did.get():
                raise OAuthTokenError("Refreshed account identity changed")
        return nonce, response

    async def refresh_session(self, session):
        identity = await self._id_resolver.did.resolve_atproto_data(session.did, force_refresh=True)
        issuer = await discover_authserver_from_pds_async(identity.pds)
        if issuer.rstrip("/") != session.authserver_iss or identity.pds.rstrip("/") != session.pds_url.rstrip("/"):
            raise OAuthTokenError("Account hosting changed; sign in again")
        token = refresh_did.set(session.did)
        try:
            return await super().refresh_session(session)
        finally:
            refresh_did.reset(token)


def signing_key(database):
    saved = database.get("oauth-client-signing-key")
    if saved is None:
        private_key = ec.generate_private_key(ec.SECP256R1())
        saved = {"pem": private_key.private_bytes(serialization.Encoding.PEM,
                 serialization.PrivateFormat.PKCS8, serialization.NoEncryption()).decode()}
        database.put("oauth-client-signing-key", saved, ttl=10 * 365 * 86400)
    private_key = serialization.load_pem_private_key(saved["pem"].encode(), password=None)
    numbers = private_key.public_key().public_numbers()
    encode = lambda n: base64.urlsafe_b64encode(n.to_bytes(32, "big")).rstrip(b"=").decode()
    kid = hashlib.sha256(private_key.public_key().public_bytes(
        serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo)).hexdigest()[:24]
    return private_key, {"kty": "EC", "crv": "P-256", "alg": "ES256", "use": "sig",
                         "kid": kid, "x": encode(numbers.x), "y": encode(numbers.y)}


def client_metadata(database, origin):
    metadata = {"client_id": origin + "/oauth-client-metadata.json", "client_name": "Open Archive",
                "client_uri": origin, "redirect_uris": [origin + "/auth/callback"],
                "scope": SCOPE, "grant_types": ["authorization_code", "refresh_token"],
                "response_types": ["code"], "application_type": "web",
                "token_endpoint_auth_method": "private_key_jwt", "token_endpoint_auth_signing_alg": "ES256",
                "dpop_bound_access_tokens": True, "jwks": {"keys": [signing_key(database)[1]]}}
    return metadata


def make_client(database, browser_key, origin):
    store = OAuthStore(database, browser_key)
    callback = origin + "/auth/callback"
    # ATProto's loopback exception allows a real login without a public server.
    options = {}
    if origin.startswith("http://127.0.0.1"):
        client_id = "http://localhost?" + urlencode({"redirect_uri": callback, "scope": SCOPE})
    else:
        client_id = origin + "/oauth-client-metadata.json"
        key, jwk = signing_key(database)
        options = {"client_secret_key": key, "client_secret_kid": jwk["kid"]}
    return ArchiveOAuthClient(client_id=client_id, redirect_uri=callback, scope=SCOPE,
                              state_store=store, session_store=store, **options)
