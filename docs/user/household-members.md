# Household members

**Members** (Členové) lists the people in your household. An administrator can invite someone with a private link. Tendo does not send invitations by email: you share the link yourself.

Everyone in a household can see the member list. Only administrators can invite people, change roles or manage passwords.

## Everyone: see who is in the household

Select **Members** (Členové) in the household navigation. The list shows each person's login and whether they are an administrator or a member. Long lists are split into pages.

## Administrators: invite someone

1. Select **Members**.
2. Select **Create invitation link** (Vytvořit odkaz na pozvánku).
3. Copy the link and send it to the person through a private channel, such as a direct message.

**What to expect:** the link is shown only once. Anyone with the link can join as a member, so do not post it anywhere shared. Each link works once, expires after 7 days, and always joins the person as a member, never as an administrator.

Under **Invitations** (Pozvánky), each invitation is listed as **Pending** (Čeká na přijetí), **Accepted** (Přijata), **Revoked** (Zrušena) or **Expired** (Vypršela). Expired links are not listed. To revoke an invitation that should no longer be used, select **Revoke** (Zrušit) and then **Yes** (Ano) to confirm. Revoking an accepted invitation does not remove the member.

If the link cannot be shown, for example because the connection dropped, select **Check again** (Zkontrolovat znovu). If the invitation was created, Tendo cannot show its link again. Revoke it and create a new one.

## Administrators: manage members

Each person's row has an **Actions for** (Akce pro) menu.

- **Make administrator** (Nastavit jako správce) gives the person the same abilities you have: inviting people, managing invitations, changing roles and helping with passwords.
- **Make member** (Nastavit jako člena) removes those abilities. The person keeps using the household and its items.

Tendo asks you to confirm and names the person. A household always needs at least one administrator, so the last administrator cannot be made a member. Make someone else an administrator first. If you make yourself a member while another administrator exists, you lose access to managing members straight away.

## Remove someone or leave the household

**Remove someone:** an administrator opens the person's **Actions for** menu and selects **Remove from household** (Odebrat z domácnosti).

**Leave:** a member, or an administrator when another administrator exists, selects **Leave household** (Opustit domácnost) in their own row on **Members**.

Tendo asks for confirmation and explains the effects:

- The person loses access to this household.
- Their items stay, but no one is assigned to them.
- Completed items stay in the history.
- Invitations and password reset links for this household stop working.
- They keep their other households, and their account keeps working.

Removal affects only this household. Deleting an account from Tendo is a separate action for installation administrators (see [Delete an account](#delete-an-account-installation-administrators)).

The last administrator of a household cannot be removed or leave. Tendo shows the action as unavailable and explains that another administrator must be made first.

After you leave, Tendo opens Home in another household you belong to. If you belong to none, it explains how to join one with an invitation.

## Administrators: rename or delete the household

Both actions are in **Household settings** (Nastavení domácnosti), at the end of the **Members** page.

- **Rename household** (Přejmenovat domácnost) changes only the name, which must be 1 to 100 characters. Members, items and history stay as they are.
- **Delete household** (Smazat domácnost) permanently deletes the household, including its items, history, people and things, and invitations. Members keep their accounts and their other households.

Tendo cannot undo a deletion. The last remaining household cannot be deleted. The only way back after a deletion is a backup taken before it (see [Back up and restore](../admin/backup-restore.md)).

## Reset a password (administrators)

**What to expect:** you cannot reset your own password through this path. Use **Change password** in your account, or ask another administrator.

1. On **Members**, open the **Actions for** menu of a person who signs in with a password.
2. Select **Reset password** (Obnovit heslo).
3. Copy the private link Tendo shows and send it to the person through a private channel. It is shown only once.

Each reset link:

- works once and expires after 24 hours,
- signs the person out everywhere when they use it, so they must sign in again,
- is replaced if you reset the same person again. Only one link can be active.

To stop an outstanding link from working, select **Cancel reset link** (Zrušit odkaz pro obnovení hesla) in the person's menu. You can also cancel a reset link created by another administrator of this household.

**Limits:**

- Only accounts with a local password can be reset. A person who signs in only through an identity provider cannot use a reset link.
- A password belongs to the person, not to one household. If the person belongs to another household, only an administrator of every household they belong to can reset it.
- Only an installation administrator can reset the password of another installation administrator.

If the only administrator forgets their password, whoever runs the installation can set a new one from the host (see [Restore a forgotten password from the host](../admin/troubleshooting.md#restore-a-forgotten-password-from-the-host)).

## Households (installation administrators)

The account that completed first-time setup administers the whole installation. Other accounts can be granted this from the host. An installation administrator sees **Admin center** (Správa) in the navigation, with **Households** (Domácnosti), **Accounts** (Účty) and **AI apps** (AI aplikace). Without it, an administrator manages their household on **Members** and sees no installation-wide list (see [No instance administrator](../admin/troubleshooting.md#no-instance-administrator)).

**Households** lists every household with its time zone and creation date. It does not show what a household contains.

- Select a household's name to see its accounts, their roles and how they sign in. Opening a household does not make you a member.
- On that page you can use **Make administrator**, **Make member** and **Remove from household** for any account, and **Add an account**.
- **Add an account** (Přidat účet) adds an existing account to the household. Search by login, choose **Role** (Role), and select **Add to household** (Přidat do domácnosti). No new account or invitation is created. A household without an administrator must receive an administrator first.
- **Create household** (Vytvořit domácnost) needs a **Household name** (1 to 100 characters), a **Time zone** (Časové pásmo) and a **First administrator** (První správce), who must be an existing account. Tendo never creates a household without an administrator.

## AI apps (installation administrators)

**AI apps** decides whether people can connect AI apps (see [Connect an AI app](account.md#connect-an-ai-app)) and what those apps may do. Nothing changes until you select **Save** (Uložit).

- **Allow AI apps in Tendo** (Povolit AI aplikace v Tendu) turns AI apps on or off for the whole installation. Turning it off pauses every connected app without disconnecting it.
- **Allow accounts to use AI apps** (Povolit AI aplikace uživatelům) applies to every account unless an account is set differently.
- **Maximum permissions** (Nejvyšší povolená oprávnění) is the most an app may do by default: **Read** (Čtení) or **Change** (Změny). Choose at least one. People can allow less for themselves, never more.

**Recent changes** (Poslední změny) lists every change to these settings, newest first. Show more (Zobrazit další) loads older ones.

To set one account differently, open **Accounts** (Účty) and choose **AI apps** on its row. Under **AI apps for this account** (AI aplikace tohoto účtu), choose **Use account defaults** (Podle výchozího nastavení účtů), **Allowed** (Povoleno) or **Not allowed** (Nepovoleno). Under **Maximum permissions** for the account, choose **Use account defaults**, **Read**, **Change** or **Read and change** (Čtení i změny). **Not allowed** pauses the account's apps without disconnecting them.

On the same page, **Connected apps** lists the apps the person has connected. **Disconnect** ends one app's access after you confirm. **Disconnect all** (Odpojit všechny aplikace) does the same for every app of the account.

If someone else changed these settings while you were editing, Tendo shows the current settings and keeps nothing of yours. Make your change again.

## Delete an account (installation administrators)

**Accounts** lists every account, including people in no household. Search by login.

Select **Delete account** (Smazat účet) on the person's row. Tendo asks you to type their login exactly before anything is deleted. Deleting an account:

- signs the person out and stops them signing in with a password or identity provider,
- removes them from every household; their assigned items stay, unassigned,
- keeps household history, and keeps their entry in People and things in each household,
**What to expect:** this cannot be undone. You cannot delete your own account here; another installation administrator must do it. If the person is the only administrator of a household, Tendo refuses and changes nothing until you make someone else an administrator there.

## Use a password reset link

An administrator may send you a private reset link. Open it in your browser.

1. Type a new password of 15 to 128 characters and save it. The link stops working after use.
2. Tendo signs you out everywhere, so every browser or phone that was signed in must sign in again. Your items and household are unchanged.
3. Sign in with your login and the new password.

If the page says the link can’t be used, it has expired, been cancelled or replaced, or has already been used. Ask an administrator for a new one.

## Accept an invitation

Open the link you were sent.

- **No account yet:** choose a login and a password (at least 15 characters), then select **Create account and join** (Vytvořit účet a připojit se). Tendo signs you in and opens the household.
- **Already signed in:** select **Join household** (Připojit se k domácnosti). If your account already belongs to another household, you keep that membership. Tendo opens the household you just joined.

If the page says the link can’t be used, it has expired, been revoked or already been used. Ask an administrator for a new one.

## Switch between households

If you belong to more than one household, select the household name in the top bar and choose another one. Tendo opens its Home and remembers your choice at your next sign-in. Switching changes only which household you are looking at, never who belongs or what they may do.
