# Your account and sign-in

**Account settings** shows the username you are signed in with and how you sign in. If you sign in with an identity provider that publishes a profile picture, that picture is your avatar when Tendo can load it; otherwise you see your initials. The picture updates the next time you sign in with that provider. Select **Account** in the household navigation to open it. On phones and tablets, select **More** first, then **Account**. If you have no household yet, **Account** is in the bottom bar directly, with no **More** button.

## Create an account

If the Tendo you use allows it, the sign-in screen has a **Create an account** button. If you do not see it, the installation does not accept new accounts; ask your household administrator for an invitation link. If you open the `/register` address of a Tendo that does not accept new accounts, the sign-in screen says so.

1. Choose a username and a password of 15 to 128 characters.
2. Select **Create account**.
3. Name your household and check its time zone, then select **Create household**.

When the household is created, Tendo opens its Home. If you followed an invitation link while you were creating your account, Tendo stays on that invitation address instead, so you can finish joining from it. Until you create a household, that is the only thing you can do in Tendo. Signing out and back in brings you back to this step. Tendo keeps the invitation link only until you reload the page; after your household exists, open the invitation link again to join.

## Sign out

Select the account button at the top right, then **Sign out**.

If your session ends while you are using Tendo, it returns you to the sign-in screen and says so. Unsaved drafts are not kept.

## Change your password

Under **Sign-in and security**, select **Change password**.

1. Type your **Current password**.
2. Type a **New password** of 15 to 128 characters.
3. Type it again under **Confirm new password**.
4. Select **Save new password**. To leave without changing anything, select **Cancel**.

- Every other browser and device signed in to your account is signed out and must sign in again with the new password.
- The browser where you made the change stays signed in.
- Connected AI apps are disconnected. Connect them again if you still want to use them.
- You can change your password only from a session that you started with your password. If you signed in with **Sign in with …**, sign out and sign in with your password first.
- An account that signs in only through an identity provider has no Tendo password to change.

If you no longer remember your password, ask an administrator for a reset link (see [Reset a password](household-members.md#reset-a-password-administrators)). If the only administrator forgets their password, whoever runs the installation can set a new one from the host.

## Leave a household

See [Remove someone or leave the household](household-members.md#remove-someone-or-leave-the-household).

## Appearance and language

- **Appearance**: choose **Use device setting**, **Light** or **Dark**. An explicit choice is saved in this browser only.
- **Language**: choose English or Czech. You can also change the language in the footer.

## Connect an AI app

You can let an AI app that supports MCP read and change your Tendo items. Only do this if you started connecting the app yourself. Whoever runs your Tendo installation must allow AI apps. If they do, add Tendo to the app as an MCP server, using your Tendo address followed by `/mcp`, for example `https://tendo.example.com/mcp`.

1. The app opens a Tendo page in your browser. If you are not signed in, sign in first. Tendo then returns you to the same request.
2. The page shows **Connect …?** with the name the app gave itself. Tendo does not check that name.
3. The page shows where you will be sent back. If that is an app on this device, another app could claim the same address, so allow it only if you started the connection yourself.
4. Read what the app will be able to do. The connection covers all your current and future households until you disconnect it.
5. Check the account under **Signed in as {username}.** If it is not yours, select **Not you? Sign out** and sign in as yourself.
6. Select **Allow** to connect, or **Deny** to refuse.

- **Allow** becomes available a moment after the page opens, so that a stray click cannot approve the request.
- A request can be answered once. It expires after 5 minutes, and the page shows when. If it expires, start connecting again in the app.
- Tendo then returns you to the app.

**Separate read and change access.** The app can:

- **Read:** see your households, items and people.
- **Change:** add, change and complete items, undo completions, and add people and things. Tendo records changes the app makes as done by you.

An app connected only for reading must be connected again to make changes.

The app cannot invite or remove people, change roles, or change your account.

If the app asks for more than your account allows, the page lists the extra permissions separately under **Your account does not allow these additional permissions:**. **Allow** does not grant them. If your account allows none of what the app asked for, the page says **… can’t be connected** and offers only **Back to the app**. To fix this:

1. Ask an instance administrator to set the default permissions for your account.
2. Check your own AI apps in **Account settings** (see below).
3. Start again in the app.

### Limit your own AI apps

**Account settings** shows an **AI apps** section when AI apps can be used for you, or when you have chosen a permission yourself. If AI apps are not available right now, the section says that no app can use these permissions at the moment, and that what is shown applies once AI apps are available again. You can still save your choices.

- **Read** and **Change** each have three choices: **Inherit**, **Allow** and **Deny**. **Inherit** follows your household's setting, and if the household has none, the default for your account.
- Above each choice, **Read** and **Change** say what applies now and who decides it: the default for your account, your household's setting or your own choice. This is for the household selected at the top of the page. It changes when you switch households.
- Your choices apply in all your households. Choosing **Allow** or **Deny** here affects every household you belong to. Choosing **Inherit** again restores the household's or Tendo's setting for each household.
- Choosing **Deny** for **Read** or **Change** stops apps from doing that in every household. Choose **Deny** for both to stop all your apps without disconnecting them.
- Each app stays limited to the permissions you approved when connecting it.
- Only you can change these choices.

Select **Save**. Nothing changes before that. If your choices changed elsewhere, for example in another tab, Tendo shows the current choices and asks you to make your change again.

### Connected apps

**Connected apps** lists the apps you have connected, with when each was connected and when its access ends at the latest. Access can end sooner, for example after 30 days without use. Tendo does not check the name each app gives itself.

- Select **Disconnect** and confirm. The app loses access at once.
- To use Tendo again, the app must connect again.
- A request already in progress may still finish.
- If AI apps are switched off for the installation, your connected apps stop working but stay listed. You can still disconnect them.
- To stop new connections for your account, an instance administrator can set AI apps for this account to **Not allowed by default**. A household or your own choice can still allow them. Until then, connected apps can be reconnected.

## Email notifications

**Email notifications** in **Account settings** holds your own email reminder choices. Nobody else can change them for you. Everything is off until you turn it on.

- **Send me email reminders** sends an email when an item needs attention. While the item still needs attention, you get a reminder every 7 days.
- **Also remind me 3 days before** adds one earlier email, sent 3 days before the item's date. It is available only while email reminders are on.

Tendo checks each household once a day, at 08:00 in the household's time zone, and sends an email only when there is something to show.

- An item assigned to a member goes only to that member.
- An unassigned item goes to everyone in the household who has reminders on.
- Items that already need attention when you turn reminders on are included in the next email.
- Emails are sent in English or Czech, following your **Language** setting.

### Confirm your address

Reminders are sent only to a confirmed address. If your identity provider verified your email address and it is linked to your account, Tendo uses that address without asking. Otherwise:

1. Enter the address and select **Send code**.
2. Type the 8-character code from the message in **Code** and select **Confirm address**. Spaces and hyphens are ignored.

- A code lasts 15 minutes and stops working after 5 wrong entries.
- Select **Send a new code** to replace it. The earlier code no longer works.
- Your current address stays in use until the new one is confirmed.
- The address is only for notifications. It cannot be used to reset a password.
- If you ask for too many codes or test emails, Tendo asks you to wait before trying again.

**Send a test email** sends one message to your confirmed address. It contains no household details.

If the section says email reminders aren’t available, whoever runs your installation has not turned email on. Your choices are kept.

## Sign in with an identity provider

Some installations offer a shared sign-in service, such as Pocket ID. When it is turned on, the sign-in screen shows **Sign in with …** below the password form. If you have a Tendo password, it keeps working.

### The first time

1. Select **Sign in with …** and approve the request at the identity provider.
2. If the sign-in is already connected to your account, you go straight in. Tendo also goes straight in when the provider confirms an address that Tendo already trusts for exactly one account.
3. Otherwise Tendo shows **Finish signing in** with two choices:
   - **Use my existing account**: enter your Tendo username and password, then select **Connect and sign in**. Tendo connects the sign-in to that account, so you are recognized next time. If the account has no email address yet, Tendo also saves the one your provider verified, unless another account uses it.
   - **Create a new Tendo account**: Tendo creates an account with a username taken from your provider profile (or a generated one when the profile has no usable name) and no password. You can then sign in only with **Sign in with …**.

**Finish signing in** lasts 10 minutes in the browser where you started. It also ends after 5 wrong passwords. To leave without choosing, select **Cancel and sign in another way**.

After this one-time confirmation, **Sign in with …** takes you straight in.

### Joining a household

A new account does not belong to a household. Tendo shows **Join a household by invitation**. Ask an administrator for an invitation link and open it while signed in. On an installation where public self-registration is off, a household administrator can also add your existing account directly (see [Add an existing account directly](household-members.md#add-an-existing-account-directly)); you then do not need a link.

- If you open the link first, select **Continue with …**. You join once sign-in is complete.
- If the invitation is no longer valid, Tendo says so and you stay signed in.

### Created a new account by mistake?

While the new account has no household, select **Connect to my existing account**, then **Remove and continue**. Tendo removes the new account and asks you to choose **Use my existing account** again. Once the new account has joined a household, this is no longer possible. Tendo never merges accounts.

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
- **Can’t connect this app.** Follow the advice under the heading, then start again in the app.
- **This request is no longer valid. Restart the connection from the app.** Start the connection again from the app.
- **Sign-in was canceled. You can try again or use your password.**
- **Other sign-in options couldn’t be loaded. Password sign-in is still available.** Use your password.
- **{provider} can’t be reached right now. You can still use your password.** The identity provider is unavailable.
- **You’re signed in, but your email address wasn’t saved to this account.** Your sign-in still works.
