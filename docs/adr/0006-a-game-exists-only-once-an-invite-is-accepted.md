# A Game exists only once an Invite is Accepted

There is no operation that creates a **Game**. An **Invite** is sent, and the **Game** is brought into being at the moment the **Invitee** accepts it, with **Colour** decided by a coin flip at that point. A **Rejected** **Invite** therefore leaves nothing behind, rather than an unplayed **Game** row to be swept up later.

Two further rules follow from a **User** being allowed only one **Game** at a time:

- **Accepting supersedes.** When an **Invite** is accepted, every other **Pending** **Invite** involving either of the two **Users** becomes **Cancelled**, and both sides are told. Without this, a **User** would hold invitations they are no longer able to accept.
- **Invites reach Online Users only.** An **Invitee** must be **Online** when the **Invite** is sent, and the server refuses it if they have dropped. This makes "the notification reaches the invited user" true by construction, and keeps unread-invite delivery out of the system entirely.

**Invites** have no expiry. They end by being answered, by the **Inviter** withdrawing them, or by being superseded.

## Considered Options

- **Create the Game when the Invite is sent**: every **Rejected** or ignored **Invite** leaves an orphan **Game**, and a **Game** can then exist with one **Player**, contradicting what a **Game** is.
- **Let the Inviter choose Colour**: more interface, and an advantage to whoever invites.
- **Allow Invites to offline Users**: requires durable unread notifications and an expiry policy, neither of which this version needs.
