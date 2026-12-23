# Your account and sign-in

**Account settings** (Nastavení účtu) shows the username you are signed in with and how you sign in. Select **Account** (Účet) in the household navigation to open it.

The guide has three parts: what everyone can do, the connections for AI apps and email reminders, and how sign-in works. Each part names the section or menu item to use.

## Everyone

### Sign out

Select the account button at the top right, then **Sign out** (Odhlásit se).

If your session ends while you are using Tendo, it returns you to the sign-in screen and says so. Unsaved drafts are not kept.

### Change your password

Under **Sign-in and security** (Přihlášení a zabezpečení), select **Change password** (Změnit heslo).

1. Type your **Current password** (Současné heslo).
2. Type a **New password** (Nové heslo) of 15 to 128 characters.
3. Type it again under **Confirm new password** (Potvrzení nového hesla).
4. Select **Save new password** (Uložit nové heslo). To leave without changing anything, select **Cancel** (Zrušit).

- Every other browser and device signed in to your account is signed out and must sign in again with the new password.
- The browser where you made the change stays signed in.
- You can change your password only from a session that you started with your password. If you signed in with **Sign in with …**, sign out and sign in with your password first.
- An account that signs in only through an identity provider has no Tendo password to change.

If you no longer remember your password, ask an administrator for a reset link (see [Reset a password](household-members.md#reset-a-password-administrators)). If the only administrator forgets their password, whoever runs the installation can set a new one from the host.

### Leave a household

See [Remove someone or leave the household](household-members.md#remove-someone-or-leave-the-household).

### Appearance and language

- **Appearance** (Vzhled): choose **Use device setting** (Podle zařízení), **Light** (Světlý) or **Dark** (Tmavý). An explicit choice is saved in this browser only.
- **Language** (Jazyk): choose English or Čeština. You can also change the language in the footer.

## Connections and notifications

### Connect an AI app

You can let an AI app that supports MCP read and change your Tendo items. Only do this if you started connecting the app yourself. Whoever runs your Tendo installation must allow AI apps. If they do, add Tendo to the app as an MCP server, using your Tendo address followed by `/mcp`, for example `https://tendo.example.com/mcp`.

1. The app opens a Tendo page in your browser. If you are not signed in, sign in first. Tendo then returns you to the same request.
2. The page shows **Connect …?** with the name the app gave itself. Tendo does not check that name.
3. The page shows **Signed in as {username}.** and **Not you? Sign out** (Nejste to vy? Odhlásit se). If the account is not yours, select that link and sign in as yourself.
4. The page shows the address the app returns to, with a note that any app on this device can claim it. Allow only if you started the connection in the app yourself.
5. Read what the app will be able to do. The connection covers all your current and future households until you disconnect it.
6. Select **Allow** (Povolit) to connect, or **Deny** (Zamítnout) to refuse.

- **Allow** appears a moment after the page opens. A click meant for something else cannot approve the request.
- A request can be answered once. It expires after 5 minutes, and the page shows when. If it expires, start connecting again in the app.
- Tendo then returns you to the app.

**Separate read and change access.** The app can:

- **Read:** see your households, items and people.
- **Change:** add, change and complete items, undo completions, and add people and things. Tendo records changes the app makes as done by you.

An app connected only for reading must be connected again to make changes.

The app cannot invite or remove people, change roles, or change your account.

If the app asks for more than your account allows, the page lists the extra permissions separately under **Your account does not allow these additional permissions:**. **Allow** does not grant them. If your account allows none of what the app asked for, the page says **… can’t be connected** and offers only **Back to the app** (Zpět do aplikace). To fix this:

1. Ask the administrator to set the maximum permissions for your account.
2. Check your own AI app settings in **Account settings** (see below).
3. Start again in the app.

#### Limit your own AI apps

**Account settings** shows an **AI apps** (AI aplikace) section when at least one permission is allowed for your account, or when your own settings are not the default (on, with **Read** and **Change**).

- **Allow my AI apps to access Tendo** (Povolit mým AI aplikacím přístup k Tendu) pauses all your apps when turned off. Connected apps are not removed and work again when you turn it back on.
- **Allowed permissions** (Povolená oprávnění) has **Read** (Čtení) and **Change** (Změny). Choose at least one.
- You can allow less than your administrator, never more. Each app stays limited to the permissions you approved when connecting it, even if you later allow more.
- Only you can change these preferences, under **User preferences** (Nastavení uživatele).

Select **Save** (Uložit). Nothing changes before that. If your settings changed elsewhere, for example in another tab, Tendo shows the current settings and asks you to make your change again.

#### Connected apps

**Connected apps** (Připojené aplikace) lists the apps you have connected, with when each was connected and when its access ends at the latest. Access can end sooner, for example after 30 days without use. Tendo does not check the name each app gives itself.

- Select **Disconnect** (Odpojit) and confirm. The app loses access at once.
- To use Tendo again, the app must connect again.
- A request already in progress may still finish.
- If AI apps are switched off for the installation, your connected apps stop working but stay listed. You can still disconnect them.
- After a long pause, an app may need connecting again.
- To stop new connections for your account, your administrator can set AI apps for this account to **Not allowed** (Nepovoleno). Until then, connected apps can be reconnected.

### Email notifications

**Email notifications** (E-mailová upozornění) in **Account settings** holds your own email reminder choices. Nobody else can change them for you. Everything is off until you turn it on.

- **Send me email reminders** (Posílat mi e-mailové připomínky) sends an email when an item needs attention. While the item still needs attention, you get a reminder every 7 days.
- **Also remind me 3 days before** (Připomenout mi také 3 dny předem) adds one earlier email, sent 3 days before the item's date. It is available only while email reminders are on.

Tendo checks each household once a day, at 08:00 in the household's time zone, and sends an email only when there is something to show.

- An item assigned to a member goes only to that member.
- An unassigned item goes to everyone in the household who has reminders on.
- An item that still needs attention is included in the next run.
- Emails are sent in English or Czech, following your **Language** setting.
- Your first reminders start with the next 08:00 run after you turn them on. A reminder is not sent for a day that has already passed.

#### Confirm your address

Reminders are sent only to a confirmed address. If your identity provider verified your email address and it is linked to your account, Tendo uses that address without asking. Otherwise:

1. Enter the address and select **Send code** (Poslat kód).
2. Type the 8-character code from the message in **Code** (Kód) and select **Confirm address** (Potvrdit adresu). Spaces and hyphens are ignored.

- A code lasts 15 minutes and stops working after 5 wrong entries.
- Select **Send a new code** (Poslat nový kód) to replace it. The earlier code no longer works.
- Your current address stays in use until the new one is confirmed.
- The address is only for notifications. It cannot be used to reset a password.
Codes and test emails are rate limited:

- starting a confirmation: 3 times per user per 15 minutes, 10 times per day, and 5 times per address per hour;
- confirming a code: 10 times per user per minute;
- sending a test email: 3 times per user per 15 minutes.

**Send a test email** (Poslat zkušební e-mail) sends one message to your confirmed address. It contains no household details.

If the section says email reminders aren’t available, whoever runs your installation has not turned email on. Your choices are kept.

## Sign in with an identity provider

Some installations offer a shared sign-in service, such as Pocket ID. When it is turned on, the sign-in screen shows **Sign in with …** (Přihlásit se přes …) below the password form. Your password always keeps working.

### The first time

1. Select **Sign in with …** and approve the request at the identity provider.
2. If the sign-in is already connected to your account, you go straight in. Tendo also goes straight in when the provider confirms an address that Tendo already trusts for exactly one account.
3. Otherwise Tendo shows **Finish signing in** (Dokončete přihlášení) with two choices:
   - **Use my existing account** (Použít stávající účet): enter your Tendo username and password, then select **Connect and sign in** (Propojit a přihlásit se). Tendo connects the sign-in to that account and saves the verified address, so you are recognized next time.
   - **Create a new Tendo account** (Vytvořit účet): Tendo creates an account with a generated username and no password. You can then sign in only with **Sign in with …**.

**Finish signing in** lasts 10 minutes in the browser where you started. It also ends after 5 wrong passwords. To leave without choosing, select **Cancel and sign in another way** (Zrušit a přihlásit se jinak).

After this one-time confirmation, **Sign in with …** takes you straight in. Your Tendo password keeps working too.

### Joining a household

A new account does not belong to a household. Tendo shows **Join a household by invitation** (Připojte se k domácnosti pomocí pozvánky). Ask an administrator for an invitation link and open it while signed in.

- If you open the link first, select **Continue with …** (Pokračovat přes …). You join once sign-in is complete.
- If the invitation is no longer valid, Tendo says so and you stay signed in.

### Created a new account by mistake?

While the new account has no household, select **Connect to my existing account** (Propojit se stávajícím účtem), then **Remove and continue** (Odstranit a pokračovat). Tendo removes the new account and asks you to choose **Use my existing account** again. Once the new account has joined a household, this is no longer possible. Tendo never merges accounts.

### What signing in with an identity provider does not do

- It does not make you an administrator.
- It does not add you to a household. You still need an invitation link.
- It does not use an email address the provider has not verified.

### Messages you may see

These are the English messages. The Czech interface shows the same message in Czech.

- **This email address is already associated with a Tendo account using a different sign-in method. If it’s your account, sign in with your Tendo password. Otherwise, ask your household administrator for an invitation link.** Sign in with your password, or ask for an invitation.
- **This sign-in is already connected to a Tendo account. Sign in with your password instead.** It was connected elsewhere while you were finishing, for example in another tab.
- **This sign-in attempt has expired or was already used. Please start again.** Select **Sign in with …** again.
- **You signed in or out in another tab while this was in progress. Please start again.** Start the sign-in again.
- **Can’t connect this app.** The connection could not be completed.
- **This request is no longer valid. Restart the connection from the app.** Start the connection again from the app.
- **Sign-in was canceled. You can try again or use your password.**
- **Other sign-in options couldn’t be loaded. Password sign-in is still available.** Use your password.
- **{provider} can’t be reached right now. You can still use your password.** The identity provider is unavailable.
- **You’re signed in, but your email address wasn’t saved to this account. Another account already uses that address.** Your sign-in still works.
