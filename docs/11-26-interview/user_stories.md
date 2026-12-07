# MVP user stories

Source: [November 26 interview with a Bethel Lab researcher](./11-26-interview_docs_notes.md)

## Explain how to join an existing lab from the homepage

As a new student, I want the homepage to explain how to join my lab before my first publication so I know whom to ask for an invite.

**Requirements**

1. Place joining instructions beside “Set up your profile and lab,” where a new student chooses how to get started.
2. Identify who can provide an invitation and when a student is eligible. Suggested copy: “Joining an existing lab? Ask your lab admin for an invitation link. You can join before your first publication.”
3. In “How it works,” describe what to do with an invitation in order: open the link, sign in with Bluesky, save your researcher profile, then choose “Join lab.”

**Acceptance criteria**

- [ ] On the signed-out homepage, a visitor can identify whom to ask and whether they need a paper by reading the text beside the setup link on desktop and mobile.
- [ ] A student who already has an invitation can find the steps from opening the link through choosing “Join lab” on the homepage. Those steps apply to a student with zero publications.

## Add a shortcut to lab publications and preserve inline abstracts

As a lab member, I want to skim abstracts on the lab page so I can recognize a paper from lab meeting.

**Requirements**

1. Add a “Jump to publications” link near the lab name, before the Researchers roster.
2. Point the link to the Publications heading on the same page so a reader can skip a long roster.
3. Keep the existing “Abstract” control beneath each paper that has abstract text. Let readers expand it, read the text, and collapse it before moving to the next title.

**Acceptance criteria**

- [ ] On a phone, tapping “Jump to publications” on a lab page with a long roster brings the Publications heading into view. The link also works with a keyboard.
- [ ] With two papers in the list, expanding and collapsing the first abstract keeps the reader on the lab page and leaves the next title available to inspect.
- [ ] A paper with no abstract still appears in the list and has no empty “Abstract” control.

## Explain where an authored paper will appear before it is added

As a first-time author, I want to see where my paper will appear before I add it so I know who can find it.

**Requirements**

1. Rename the “Add papers” heading to “Add a paper you authored” so the purpose is clear before the author starts a search.
2. In the search results, keep the title, author list, and publication year visible when available so the author can check a coauthor’s name and the year before selecting the paper.
3. Expand the note immediately above “Add selected papers.” Suggested copy: “Selected papers will be public on your ATProto account and visible on your Open Archive researcher profile. If you belong to a lab, visitors can also find them in its publication list.”

**Acceptance criteria**

- [ ] Before entering a search, a researcher can tell that this action is for papers they authored or coauthored.
- [ ] Given two search results with author and year metadata, the researcher can identify the intended paper and select it independently. Searching and selecting leave their public profile unchanged until they choose “Add selected papers.”
- [ ] Before submitting, a lab member can read the note beside the button and identify both Open Archive destinations. A researcher without a lab can tell that their paper will be visible on their profile and that lab visibility depends on membership.
