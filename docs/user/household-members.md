# Household members

**Members** lists the people in your household. Tendo does not send invitations by email. A household administrator creates a private link and shares it.

Tendo has three roles:

- A **Household administrator** manages one household: its members, invitations and settings.
- A **Member** uses the household.
- An **Instance administrator** manages the whole Tendo installation. This is a separate grant, not a household role, and it does not make anyone a member of a household (see [Instance administrators](#instance-administrators)).

In this guide, "administrator" without another word means the household administrator.

## Everyone

### See who is in the household

Select **Members** in the household navigation. On phones and tablets, select **More** first. Each row shows the person's username and whether they are a **Household administrator** or a **Member**. Everyone can see the list. Only household administrators can change it.

### Accept an invitation

Open the link you were sent.

- **No account yet:** choose a **Username** of at least 3 characters. Use lowercase letters, numbers, dots, underscores or hyphens. Choose a password of 15 to 128 characters. Select **Create account and join**. Tendo signs you in and opens the household.
- **Already signed in:** select **Join household**. Your other households stay as they are. Tendo opens the household you just joined.

If sign-in fails right after you create the account, the account is ready. Sign in with the same username and password.

If Tendo shows **This invitation link may have expired, been revoked or already been used. Ask for a new one.**, ask an administrator for a new link.

### Use a password reset link

An administrator may send you a private reset link. Open it in your browser.

1. Type a new password of 15 to 128 characters. Type it again under **Confirm new password**.
2. Select **Save new password**.
3. Sign in with your username and the new password.

The link works once. Using it signs you out on every device and disconnects your AI apps. Your items and household are unchanged.

If the page says **This reset link can’t be used**, the link has expired, been cancelled or replaced, or has already been used. Ask an administrator for a new one.

### Switch between households

If you belong to more than one household, select the household name in the top bar and choose another one. Tendo opens its Home and remembers your choice at your next sign-in. Switching changes only which household you are looking at, never who belongs or what they may do.

## Remove someone or leave the household

### Remove someone (administrators)

An administrator opens the person's **Actions for** menu and selects **Remove from household**. Tendo asks you to confirm.

### Leave a household

- **Member:** select **Leave household** in your own row on **Members**.
- **Administrator:** open the **Actions for** menu in your own row and select **Leave household**. This works only when the household has another administrator.

Tendo asks you to confirm.

If you are the last administrator, **Leave household** is unavailable and Tendo says **A household needs at least one household administrator. Make someone else a household administrator first.** The last household administrator cannot be removed either.

### What happens when someone is removed or leaves

- The person loses access to this household.
- Items assigned to them stay, but no one is assigned to them.
- Completed items stay in the history.
- Their entry in **People and things** stays, but it is no longer linked to their account.
- Invitations they created that nobody has accepted yet stop working.
- Password reset links for this household that involve them stop working.
- They keep their other households, and their account keeps working.

Removal affects only this household. To delete an account, see [Delete an account](#delete-an-account-instance-administrators), which is for instance administrators.

### After you leave

Tendo shows Home for another household you belong to, with the message **You left {household}. Choose another household in the menu above.** If you belong to no other household, it shows **You left {household}. Join another household with an invitation link.** Home then shows **Join a household by invitation**.

## Household administrators

### Invite someone

1. Select **Members**.
2. Select **Create invitation link**.
3. Copy the link and send it to the person through a private channel, such as a direct message. Tendo shows the link only once.

- Anyone with the link can join as a member. Do not post it anywhere shared.
- Each link works once, expires after 7 days, and always makes the person a member, never an administrator.

Under **Invitations**, each invitation is listed as **Pending**, **Accepted** or **Revoked**. Expired invitations are never listed. Create a new link if needed. Only administrators can create, see or revoke invitations.

To revoke an invitation that should no longer be used, select **Revoke** and then **Yes**. An accepted invitation cannot be revoked. To take away someone's access, [remove them from the household](#remove-someone-or-leave-the-household).

If the link cannot be shown, for example because the connection dropped:

1. Select **Check again**.
2. If the invitation was created, Tendo cannot show its link again. Select **Revoke that invitation**, then create a new link.

### Add an existing account directly

A household administrator can add a person who already has a Tendo account, without an invitation link.

1. Select **Members**.
2. Select **Add existing account**.
3. Type the person's username exactly as they use it to sign in. There is no search and no list of accounts.
4. Select **Add to household**.

The person is added as a **Member**, never as a household administrator, and sees the household straight away. If they already belong to the household, Tendo says so and changes nothing.

- The button is shown only while public self-registration is off (`TENDO_REGISTRATION_ENABLED=false`). While it is on, use an invitation link instead.
- Only the household's own administrators can add people to it. An administrator of another household cannot.
- The person did not accept the membership. It is marked as added directly, and it cannot be used to reset their password. Their password can still be reset through a membership that an administrator did not add directly. They can leave the household like any member.
- An unknown, deleted or not-yet-set-up username gets the same answer: **No account with this username can be added.** Tendo does still tell a household administrator whether a live account has that username, so do not treat usernames as private from household administrators.
- You can try 5 times a minute and 20 times an hour. Failed attempts count.

### Manage members

Each person's row has an **Actions for** menu.

- **Make household administrator** gives the person the same abilities you have: inviting and removing people, changing roles, resetting passwords, renaming or deleting the household, and changing its time zone.
- **Make member** removes those abilities. The person keeps using the household and its items.

Tendo asks you to confirm and names the person. A household always needs at least one administrator, so the last administrator cannot be made a member. Make someone else an administrator first. If you make yourself a member while another administrator exists, you lose the ability to manage members straight away.

### Rename, change the time zone or delete the household

These actions are in **Household settings**, at the end of the **Members** page. The settings also show the household's current time zone.

- **Rename household** changes only the name. It must be 1 to 100 characters. Members, items and history stay as they are.
- **Change time zone** sets the zone the household's dates and reminders use. Tendo works out "today", overdue items and the daily email from this zone. Items keep their due dates and history keeps its times; only how they are read changes. Choose the zone where the household lives.
- **Delete household** permanently deletes the household, including:
  - its items, history, people and things;
  - its invitations and password reset links.
- Members keep their accounts and their other households. People whose default household was this one move to another of their households, or to none.

Tendo cannot undo a deletion. The only household in an installation cannot be deleted. The only way back after a deletion is a backup taken before it (see [Back up and restore](../admin/backup-restore.md)).

### Reset a password (administrators)

Use this when a person has forgotten their password. Only accounts with a local password can be reset.

1. On **Members**, open the **Actions for** menu of the person.
2. Select **Reset password**.
3. Read the dialog. The current password keeps working until the link is used. Using the link signs the person out on every device. The link works once and expires after 24 hours.
4. Select **Create link**.
5. Copy the private link Tendo shows and send it to the person through a private channel. Tendo shows it only once.

Creating a new link replaces the old one. Only one link can be active for a person at a time. To stop an outstanding link, select **Cancel reset link** in the person's menu. You can also cancel a reset link created by another administrator of this household.

**Limits:**

- You cannot reset your own password here. Use **Change password** in your account, or ask another administrator.
- Only accounts with a local password can be reset. A person who signs in only through an identity provider (**Sign in with …**) has no password to reset.
- A password belongs to the person, not to one household. Only an administrator of every household they belong to can reset it.
- Only an instance administrator can reset the password of another instance administrator.
- A link stops working if, before it is used, the person joins a household you do not administer, or becomes an instance administrator while you are not one, or you stop administering this household.
- A person whose every membership was added directly by an administrator (see [Add an existing account directly](#add-an-existing-account-directly)) cannot be reset.
- If someone was added directly to your household, you can cancel their reset link only if you could also reset their password. Otherwise Tendo says so and the link stays.

If the only administrator forgets their password, whoever runs the installation can set a new one from the host (see [Restore a forgotten password from the host](../admin/troubleshooting.md#restore-a-forgotten-password-from-the-host)).

## Instance administrators

The account that completed first-time setup administers the whole installation. Other accounts can be granted this from the host. An instance administrator sees **Admin center** in the navigation, with **Households**, **Accounts** and **AI apps**, and **Instance administrator** under their username in **Account settings**. Without it, a household administrator manages their household on **Members** and sees no installation-wide list (see [No instance administrator](../admin/troubleshooting.md#no-instance-administrator)).

### Households (instance administrators)

**Households** lists every household by name, with its creation date beside it on wider screens. It does not show what a household contains. On a narrow screen the date is not in the list, so open a household to see when it was created. Its time zone is in **Household settings** on that page.

- Select a household to see its accounts, their roles and how they sign in. Opening a household does not make you a member.
- On that page you can use **Make household administrator**, **Make member** and **Remove from household** for any account.
- You can also rename the household, change its time zone or delete it from its page, with the same rules as for a household administrator (see [Rename, change the time zone or delete the household](#rename-change-the-time-zone-or-delete-the-household)).
- **AI apps** sets what members' AI apps may do in that household, the same section a household administrator has on **Members** (see [AI apps](#ai-apps-instance-administrators)).
- **Add an account** adds an existing account to the household. Search by username, choose **Role**, and select **Add to household**. No new account or invitation is created. A household without an administrator must receive an administrator first.
- **Create household** needs a **Household name** of 1 to 100 characters, a **Time zone** and a **First household administrator**, who must be an existing account. Tendo never creates a household without a household administrator.

### AI apps (instance administrators)

**AI apps** sets whether people can connect AI apps (see [Connect an AI app](account.md#connect-an-ai-app)) and what they may do by default. These are defaults: households and people can override them. Nothing changes until you select **Save**.

- **Allow AI apps in Tendo** turns AI apps on or off for the whole installation.
  - Turning it off pauses every connected app. The apps stay connected, and they resume when you turn it on again.
  - If AI apps are disabled in the server configuration, Tendo says so. Enable them there before people can connect an app.
- **Allow AI apps by default** applies to every account unless an account is set differently.
- **Default permissions** sets what apps may do by default. It has two checkboxes, **Read** and **Change**, and at least one must be checked; Tendo asks you to choose one before you save an empty set. A checked box allows that permission by default. Households and people can set their own **Inherit**, **Allow** or **Deny** for each permission, and the installation's default applies where neither sets one.
  - **Read**: view households, items, people and things.
  - **Change**: add and edit items, add people and things, complete items and undo completions. Change does not include reading, so check both if apps need to read too.

**Recent changes** lists changes to these settings, including those made to households and to people's own choices. **Show more** loads older ones.

To set one account differently, open **Accounts**, open the **⋮** menu on its row and choose **AI apps**.

- Under **AI apps by default** for the account, choose **Use account defaults**, **Allowed** or **Not allowed**.
- **Not allowed** sets this account's default to off. Apps that depend on the default stop, but a household or the person can still allow them. Nothing is disconnected.
- Under **Default permissions** for the account, choose **Use account defaults**, **Read**, **Change** or **Read and change**.

The **AI apps** section of one household is on **Members** for its household administrators, and on the household's page under **Households** in the Admin center for instance administrators, who need not be members. For each of **Read** and **Change**, choose **Inherit**, **Allow** or **Deny** for every member of that household. The line above the choices says what applies now and whether the household or the Tendo default decides it. Under **Inherit**, the line says that each member follows their own default: the Tendo default allows or doesn't allow the permission, and an instance administrator can set individual accounts differently. A member's own choice in **Account settings** still takes priority over the household's. These settings apply while AI apps are available in Tendo.

Tendo uses the most specific choice that is set, for each permission on its own: the person's own choice first, then the household's, then the installation's default.

- A person's own **Deny** applies in every household, even where the household allows the permission.
- A person's own **Allow** applies even where the household has set **Deny**.
- Choosing **Inherit** clears an override, so the next level applies again.

On the same page, **Connected apps** lists the apps the person has connected. **Disconnect** ends one app's access after you confirm. **Disconnect all** does the same for every app of the account.

If someone else changed these settings while you were editing, Tendo shows the current settings and keeps nothing of yours. Make your change again.

### Change a username (instance administrators)

Use this when a person signs in only through an identity provider and their generated username is unclear. Open the **⋮** menu on the person's row, select **Change username**, type the new username and confirm. Only the username changes: the account, its sign-in through the provider, its household memberships and its data stay the same. The person keeps signing in with single sign-on as before. Their name in **People and things** does not change; a household administrator can rename it there.

The action is offered only for accounts that have no Tendo password. An account with a password keeps its username. If the username is taken by another account, or the list is out of date, Tendo says so and changes nothing. See [ADR 0028](../adr/0028-installation-login-rename.md).

### Delete an account (instance administrators)

**Accounts** lists every account, including people in no household, and marks each **Instance administrator**. Search by username. **Last activity** shows the date and time the account last used Tendo, as recorded by the server. **Unknown** means Tendo has no record of it; it does not mean the account was never used.

Open the **⋮** menu on the person's row and select **Delete account**. Tendo asks you to type their username to confirm. Nothing is deleted before that.

Deleting an account:

- signs the person out and stops them signing in with a password or single sign-on;
- removes them from every household. Their assigned items stay, but become unassigned;
- cancels invitations they created that nobody has accepted yet;
- stops reset links that were sent to them or created by them, in every household;
- keeps household history, without their account;
- keeps their entry in **People and things** in each household. A household administrator can rename or archive it;
- frees their username for a new account.

This cannot be undone.

You cannot delete your own account here. Another instance administrator must do it. If the person is the only household administrator of a household, Tendo refuses and changes nothing. Make someone else a household administrator there first. The last instance administrator cannot be deleted.
