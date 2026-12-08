"""Optional institutional mailbox checks through Resend."""

import hashlib
import json
import os
import re
import secrets
import time
from datetime import datetime, timezone

import httpx
from fastapi import HTTPException

from .storage import normalized_name

DOMAIN = r"(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}"
EMAIL = r"[a-zA-Z0-9_+.'%-]+@(" + DOMAIN + ")"
CODE_TTL = 600
VERIFICATION_TTL = 365 * 86400


class AffiliationEmail:
    def __init__(self, database):
        self.database = database
        self.api_key = os.environ.get("RESEND_API_KEY", "")
        self.sender = os.environ.get("AFFILIATION_EMAIL_FROM", "")
        configured = json.loads(os.environ.get("AFFILIATION_EMAIL_DOMAINS", "{}"))
        if not isinstance(configured, dict) or any(
            not re.fullmatch(DOMAIN, domain) or not normalized_name(name) for domain, name in configured.items()
        ):
            raise ValueError("AFFILIATION_EMAIL_DOMAINS must map lowercase domains to institution names.")
        self.domains = {domain: normalized_name(name) for domain, name in configured.items()}

    def eligible(self, institution):
        return bool(self.api_key and self.sender and normalized_name(institution) in self.domains.values())

    def verified_date(self, profile):
        if not profile or not profile.get("did"):
            return None
        evidence = self.database.get("affiliation:confirmed:" + profile["did"])
        if evidence and evidence["institution"] == normalized_name(profile.get("institution")):
            return evidence["date"]
        return None

    async def start(self, did, institution, address):
        institution = normalized_name(institution)
        email = re.fullmatch(EMAIL, address, re.IGNORECASE | re.ASCII)
        if not email or self.domains.get(email[1].lower()) != institution:
            raise HTTPException(400, "Enter an approved email address for the institution saved on your profile.")

        # The service runs one worker. Reserve send slots before awaiting the provider.
        now = int(time.time())
        day, seconds = divmod(now, 86400)
        total_key = f"affiliation:daily:{day}"
        sender_key = f"affiliation:daily:{day}:{did}"
        total = self.database.get(total_key) or 0
        sends = self.database.get(sender_key) or {"count": 0, "last": 0}
        cooldown = 60 - (now - sends["last"])
        if cooldown > 0:
            raise HTTPException(429, "Wait a minute before requesting another code.", headers={"Retry-After": str(cooldown)})
        if sends["count"] >= 5 or total >= 90:
            raise HTTPException(429, "The daily limit is reached. Try again tomorrow.")
        self.database.put(total_key, total + 1, ttl=86400 - seconds)
        self.database.put(sender_key, {"count": sends["count"] + 1, "last": now}, ttl=86400 - seconds)

        code = f"{secrets.randbelow(100000000):08d}"
        digest = hashlib.sha256(code.encode()).hexdigest()
        self.database.put("affiliation:challenge:" + did, {
            "digest": digest, "institution": institution, "expires": now + CODE_TTL, "attempts": 5,
        }, ttl=CODE_TTL)
        try:
            async with httpx.AsyncClient(timeout=8) as client:
                response = await client.post("https://api.resend.com/emails",
                    headers={"Authorization": "Bearer " + self.api_key},
                    json={"from": self.sender, "to": [address], "subject": "Your Open Archive verification code",
                          "text": f"Your Open Archive code is {code}. It expires in 10 minutes.\n\n"
                                  "If you did not request this email, you can ignore it."})
                response.raise_for_status()
        except httpx.HTTPError:
            # A timed-out request may still deliver an email, so keep its code valid.
            raise HTTPException(503, "Email delivery could not be confirmed. If no code arrives, try again in a minute.") from None

    def pending_challenge(self, did, institution):
        challenge = self.database.get("affiliation:challenge:" + did)
        if challenge and challenge["institution"] == normalized_name(institution) and challenge["expires"] > time.time():
            return challenge
        return None

    def confirm(self, did, institution, code):
        key = "affiliation:challenge:" + did
        challenge = self.pending_challenge(did, institution)
        now = time.time()
        if not challenge:
            raise HTTPException(400, "Request a new code before trying again.")
        if not secrets.compare_digest(challenge["digest"], hashlib.sha256(code.encode()).hexdigest()):
            challenge["attempts"] -= 1
            if not challenge["attempts"]:
                self.database.delete(key)
                raise HTTPException(400, "Too many incorrect codes. Request a new code.")
            self.database.put(key, challenge, ttl=challenge["expires"] - now)
            raise HTTPException(400, "That code is incorrect.")
        self.database.delete(key)
        date = datetime.fromtimestamp(now, timezone.utc).date().isoformat()
        self.database.put("affiliation:confirmed:" + did,
                          {"institution": challenge["institution"], "date": date}, ttl=VERIFICATION_TTL)
