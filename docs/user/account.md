# Your account and sign-in

**Account settings** (Nastavení účtu) shows the login you are signed in with and how you sign in. Select **Account** (Účet) in the household navigation to open it.

## Sign out

Select the account button at the top right, then **Sign out** (Odhlásit se).

If your session ends while you are using Tendo, it returns you to the sign-in screen and says so. Unsaved drafts are not kept.

## Change your password

Under **Sign-in and security** (Přihlášení a zabezpečení), select **Change password** (Změnit heslo).

1. Type your **Current password** (Současné heslo).
2. Type a **New password** (Nové heslo) of 15 to 128 characters.
3. Select **Save new password** (Uložit nové heslo). To leave without changing anything, select **Cancel** (Zrušit).

Every other browser and device signed in to your account is signed out and must sign in again with the new password. The browser where you made the change stays signed in.

You can change your password only from a session that you started with your password. If you signed in with **Sign in with …**, sign out and sign in with your password first. An account that signs in only through an identity provider has no Tendo password to change.

If you no longer remember your password, ask an administrator for a reset link (see [Reset a password](household-members.md#reset-a-password-administrators)).

To leave a household, see [Leave a household](household-members.md#remove-someone-or-leave-the-household).

## Connect an AI app

You can let an AI app that supports MCP read and change your Tendo items. Only do this if an app you started connecting yourself asks for it.

Whoever runs your Tendo installation must allow AI apps. If they do, add Tendo to the app as an MCP server, using your Tendo address followed by `/mcp`, for example `https://tendo.example.com/mcp`.

1. The app opens a Tendo page in your browser. If you are not signed in, sign in first; Tendo then returns you to the same request.
2. The page asks **Connect …?** with the name the app gave itself. Tendo does not check that name.
3. Read what the app will be able to do. The connection covers all your households, now and in future, until you disconnect it.
4. Select **Allow** (Povolit) to connect, or **Deny** (Zamítnout) to refuse.

**Allow** appears a moment after the page opens, so a click meant for something else cannot approve the request. Tendo then returns you to the app. A request lasts 5 minutes. If it expires, start connecting again in the app.

**What to expect:** the app acts as you. It can read households, items, item history, and people and things. With change access, it can also create and change items, mark items done, undo a completion, and add people and things. It cannot invite or remove people, change roles, or change your account.

If the app asks for more than your account allows, the page lists the extra permissions separately under **Your account does not allow these additional permissions:**. **Allow** does not grant them. If your account allows none of what the app asked for, the page says **… can’t be connected** and offers only **Back to the app** (Zpět do aplikace).

### Limit your own AI apps

When AI apps are allowed for your account, **Account settings** shows an **AI apps** section.

- **Allow my AI apps to access Tendo** (Povolit mým AI aplikacím přístup k Tendu) pauses all your apps when turned off. Connected apps are not removed and work again when you turn it back on.
- **Allowed permissions** (Povolená oprávnění) has **Read** (Čtení) and **Change** (Změny). Choose at least one. You can allow less than your administrator, never more.

Select **Save** (Uložit). Nothing changes before that. If your settings changed elsewhere, for example in another tab, Tendo shows the current settings and asks you to make your change again.

### Connected apps

**Connected apps** (Připojené aplikace) lists the apps you have connected, with when each was connected and when its access ends at the latest. Access can end sooner, for example after a long time without use. The name each app gives itself is not checked by Tendo.

Select **Disconnect** (Odpojit) and confirm. The app loses access at once. To use Tendo again, the app must connect again. A request already in progress may still finish.

If AI apps are switched off for the installation, your connected apps stop working but stay listed. You can still disconnect them.

## Email notifications

**Email notifications** (E-mailová upozornění) in **Account settings** holds your own email reminder choices. Nobody else can change them for you.

Tendo sends reminders once a day for each household, at 08:00 in the household's time zone. It sends an email only when there is something to show.

- **Send me email reminders** (Posílat mi e-mailové připomínky) sends a reminder when an item needs attention. While the item still needs attention, you get a reminder every 7 days.
- **Also remind me 3 days before** (Připomenout mi také 3 dny předem) adds one earlier reminder, sent 3 days before the item's date. It is available only while email reminders are on.

An item assigned to a member goes only to that member. An unassigned item goes to everyone in the household who has reminders on.

Your first reminders start with the next 08:00 household run after you turn them on. A reminder is not sent for a day that has already passed. Emails are sent in English or Czech, following your **Language** setting.

### Confirm your address

Reminders are sent only to a confirmed address. If your identity provider verified your email address and it is linked to your account, Tendo uses that address without asking. Otherwise:

1. Enter the address and select **Send code** (Poslat kód).
2. Type the 8-character code from the message in **Code** (Kód) and select **Confirm address** (Potvrdit adresu).

A code lasts 15 minutes and stops working after 5 wrong entries. Select **Send a new code** to replace it. Your current address stays in use until the new one is confirmed. The address is only for notifications; you cannot sign in with it.

**Send a test email** (Poslat zkušební e-mail) sends one message to your confirmed address. It contains no household details.

If the section says email reminders aren’t available, whoever runs your installation has not set up email. Your choices are kept.

## Appearance and language

- **Appearance** (Vzhled): choose **Use device setting** (Podle zařízení), **Light** (Světlý) or **Dark** (Tmavý). An explicit choice is saved in this browser only.
- **Language** (Jazyk): choose English or Čeština. You can also change the language in the footer.

## Sign in with an identity provider

Some installations offer a shared sign-in service, such as Pocket ID. When it is turned on, the sign-in screen shows **Sign in with …** (Přihlásit se přes …) below the password form. Your password always keeps working.

### The first time

1. Select **Sign in with …** and approve the request at the identity provider.
2. If the sign-in is already connected to your account, or the provider confirms an address that Tendo already trusts for exactly one account, you go straight in.
3. Otherwise Tendo shows **Finish signing in** (Dokončete přihlášení) with two choices:
   - **Use my existing account** (Použít stávající účet): enter your Tendo login and password, then select **Connect and sign in** (Propojit a přihlásit se). Tendo connects the sign-in to that account and saves the verified address, so you are recognized next time. If another account already uses that address, Tendo signs you in but does not save the address.
   - **Create a new Tendo account** (Vytvořit účet): Tendo creates an account with a generated login and no password. You can then sign in only with **Sign in with …**.

**Finish signing in** lasts 10 minutes in the browser where you started. To leave without choosing, select **Cancel and sign in another way** (Zrušit a přihlásit se jinak).

After this one-time confirmation, **Sign in with …** takes you straight in. Your Tendo password keeps working too.

### Joining a household

A new account does not belong to a household. Tendo shows **Join a household by invitation** (Připojte se k domácnosti pomocí pozvánky). Ask an administrator for an invitation link and open it while signed in. If you open the link first, select **Continue with …**; you join once sign-in is complete. If the invitation is no longer valid, Tendo says so and you stay signed in.

### Created a new account by mistake?

While the new account has no household, select **Connect to my existing account** (Propojit se stávajícím účtem), then **Remove and continue** (Odstranit a pokračovat). Tendo removes the new account and asks you to choose **Use my existing account** again. Once the new account has joined a household, this is no longer possible. Tendo never merges accounts.

### What signing in with an identity provider does not do

- It does not make you an administrator.
- It does not add you to a household. You still need an invitation link.
- It does not use an email address the provider has not verified.

### Messages you may see

- **This email address is already associated with a Tendo account using a different sign-in method.** If it is your account, sign in with your Tendo password. Otherwise ask your household administrator for an invitation link.
- **This sign-in is already connected to a Tendo account.** It was connected elsewhere while you were finishing, for example in another tab. Start again.
- **This sign-in attempt has expired.** Select **Sign in with …** again.
- **You're signed in, but your email address wasn’t saved to this account.** Another account already uses that address. Your sign-in still works.
- **Sign-in was canceled.** Try again, or use your password.
- **… can’t be reached right now.** The identity provider is unavailable. Use your password.
