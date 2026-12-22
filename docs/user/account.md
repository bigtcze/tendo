# Your account and sign-in

Choose **Account** in the household navigation to open **Account settings**. It shows the login you are signed in with and, for a password or single sign-on sign-in, the sign-in method you used. On phones and tablets, household destinations are in a bar at the bottom of the screen; on computers they are in a sidebar on the left. To sign out, select your initial at the right of the top bar (on computers it also shows your login) and choose **Sign out**; the same menu says which account you are signed in as and opens **Account settings**. If your session ends, Tendo returns you to sign-in and says so; unsaved drafts are not kept.

## Changing your password

In **Account settings**, under **Sign-in and security**, select **Change password** to open the form inside that row. Tendo asks for the password you use now and for the new one. The new password must be 15 to 128 characters. Select **Save new password** to change it, or **Cancel** to close the form without changing anything.

After the change, every other browser and device signed in to your account is signed out and has to sign in again with the new password. The browser where you made the change stays signed in. The same happens when an administrator resets your password through a reset link, or when whoever runs your Tendo installation sets a new password for you from the host.

You can only change your password from a session you started with that password. If you signed in with **Sign in with …**, sign out and sign in with your password first; a session opened that way cannot replace the Tendo password, even when your account also has one. An account that signs in only through the identity provider has no Tendo password to change.

If you no longer remember your current password, changing it here is not possible: ask an administrator for a reset link (see [Household members and invitations](household-members.md#reset-a-password-administrators)), or ask whoever runs your Tendo installation to set a new password from the host.

Household membership is managed on **Members**, not here. To leave a household, use your own row on **Members** and select **Leave household** (see [Remove someone or leave the household](household-members.md#remove-someone-or-leave-the-household)).

## Connect an AI app

If whoever runs your Tendo installation has switched AI apps on, you can connect an AI app that supports MCP to your Tendo account. In the app, add Tendo as an MCP server with the address they give you, normally your Tendo address followed by `/mcp`, for example `https://tendo.example.com/mcp`.

The app then opens a Tendo page in your browser. If you are not signed in, sign in first, with your password or **Sign in with …**; Tendo brings you back to the same request afterwards. The page shows:

- **Connect …?** with the name the app gave itself. Tendo has not checked that name, so connect only an app you started connecting yourself.
- Where Tendo sends you back afterwards: a website address, an app on this computer, or an app on this device.
- What the app will be able to do, and that this covers all your current and future households until you disconnect it. This is only what your account allows AI apps to do: if the app asked for more, the page lists that part separately under **Your account does not allow these additional permissions:**, and **Allow** does not give it.
- Which account you are signed in as, with **Not you? Sign out**.

If your account allows AI apps nothing the app asked for, for example because AI apps are not allowed for your account, the page says **… can’t be connected** instead and lists what the app asked for. There is no **Allow**; **Back to the app** tells the app the connection was refused. Your administrator decides what AI apps may do for your account; if you limited your own AI apps, change that in [AI apps](#ai-apps) on **Account settings**. Then start connecting again in the app.

Select **Allow** to connect the app or **Deny** to refuse. **Allow** becomes available a moment after the page appears, and again a moment after you come back to the tab, so a click meant for something else cannot approve it. Tendo then shows **Returning to the app…** and hands you back to the app; you can close the tab if nothing happens. A request lasts 5 minutes and can be answered once; to try again, start connecting again in the app.

The app acts as you: it sees and changes only what you could in Tendo yourself, and what it changes is recorded as done by you. With read access it can list your households and your role in each, list and search a household's items, read an item and its history of completions, and list the people and things items are about. With change access it can also create items, change an item (including its date and how it repeats), mark an item done, undo a completion, and add a person or thing. It cannot invite or remove people, change roles, or change your account. If you connected an app to only read and it tries to change something, Tendo tells the app which access it needs, so it can ask you to connect it again with change access.

## AI apps

When AI apps are allowed for your account, **Account settings** has an **AI apps** section where you decide what the AI apps you connect may do for you. You can allow less than your administrator allows, never more.

- **Current permissions** says, in one line, what your apps may do at this moment: read and change, read only, change only, or nothing. It already takes into account the server, the installation, your administrator and your own choice below.
- **Allow my AI apps to access Tendo** pauses all your apps when you turn it off: no app can be connected and connected apps stop working, but they are not disconnected. They work again when you turn it back on.
- **Allowed permissions** has **Read** and **Change**; choose at least one. If your administrator does not allow one of them for your account, it says so under it; you can still choose it, but it changes nothing until your administrator allows it.

Select **Save** to keep your choice; nothing changes before that. Each app is still limited to what you approved when you connected it, so a wider choice here does not give an app more than it already has. If these settings changed in the meantime, in another tab or by your administrator, Tendo shows them as they are now and asks you to make your change again.

The section is not shown when AI apps are not allowed for your account, unless you have already narrowed your own choice; then it shows your choice and says it applies once your administrator allows AI apps.

## Connected apps

If you have connected an AI app to Tendo, **Account settings** shows a **Connected apps** section. It is not shown when you have no connected apps. Each entry shows the name the app gave itself (Tendo has not checked it), when you connected it, whether it can only read or can also change items, and the date its access ends by at the latest. Access can end sooner, for example when the app has not been used for a long time.

Select **Disconnect** next to an app and confirm. The app loses access at once and cannot use Tendo again until you connect it again from the app. A request it had already started may still finish. You can only see and disconnect your own apps.

If whoever runs your Tendo installation has switched AI apps off, your connected apps stop working but are not removed: they still appear here and you can still disconnect them. They work again if AI apps are switched back on.

## Email notifications

**Email notifications** in **Account settings** holds your own choices about email reminders. Nobody else can change them for you, and everything is off until you turn it on.

Tendo sends reminders by email once a day for each household, at 08:00 in the household's time zone. It sends an email only when there is something to show. There are no emails about other activity, and there are no settings for individual items.

- **Send me email reminders** covers a reminder when an item needs attention. While the item still needs attention, you get it again every 7 days.
- **Also remind me 3 days before** adds one earlier reminder, 3 days before an item's date. It is available while email reminders are on.

An item that has a responsible member goes only to that member. An item with no responsible member goes to everyone in the household who has reminders on.

Reminders start with the next 08:00 household run after you turn them on. That can be the same day if it is still before 08:00 where the household is. Tendo does not send a reminder for a day that has already passed; an item that still needs attention is included in the next run. Emails are sent in English or Czech, following **Language** on this page.

Reminders go only to a confirmed address. If your identity provider verified your email address and that sign-in is connected to your account, Tendo uses that address without asking again. Otherwise, or to use a different address:

1. Enter the address and select **Send code**.
2. Type the 8-character code from the message and select **Confirm address**.

A code lasts 15 minutes, works once, and stops working after 5 wrong entries; **Send a new code** replaces it. Your current address stays in use until the new one is confirmed. This address is only for notifications: you cannot sign in or reset a password with it.

**Send a test email** sends one message to your confirmed address, without any household details. Tendo limits how often you can ask for codes and test emails.

If the section says that email reminders aren't available, whoever runs your Tendo installation has not set up email. Your saved choices are kept.

## Appearance and language

Under **Preferences** in **Account settings**, **Appearance** matches this device, or you can select **Light** or **Dark**. The explicit choice is saved in this browser only. **Language** lets you choose English or Čeština; you can also change the language in the footer.

## Sign in with your identity provider

Some households set up a shared sign-in service, such as Pocket ID. When the administrator has turned it on, the sign-in screen shows a **Sign in with …** button below the password form. Your password always keeps working, even if that service is down.

### The first time

Select **Sign in with …** and approve the request at the identity provider. If this sign-in is already connected to your Tendo account, or the provider confirms an email address that Tendo already trusts for exactly one account, you go straight to your household. Otherwise Tendo shows **Finish signing in** with two choices:

- **Use my existing account:** enter your Tendo username and password, then select **Connect and sign in**. Tendo connects the sign-in to that account and saves the verified email address from the identity provider, so you are recognized next time. If someone else's account already uses that address, Tendo signs you in but does not save it and tells you so.
- **Create a new Tendo account:** Tendo creates an account with a generated username such as `member-k3x9q2ab` and no password. You sign in to it only with **Sign in with …**.

**Finish signing in** lasts 10 minutes in the browser where you started. To leave without choosing, select **Cancel and sign in another way**.

This is the only way to connect a sign-in to an account you already have; **Account settings** has no separate connect step. After that one-time confirmation, **Sign in with …** takes you straight in, and your Tendo password keeps working too.

### Joining a household

A new account does not belong to a household. Tendo shows **Join a household by invitation**: ask an administrator for an invite link and open it while signed in. If you open the invite link first, you can select **Continue with …** on the invite page; you then join the household as soon as you finish signing in. If the invitation is no longer valid, you are still signed in and Tendo says so.

### Created a new account by mistake?

While the new account has no household, select **Connect to my existing account** on the **Join a household by invitation** screen, then **Remove and continue**. Tendo removes the new account and shows **Finish signing in** again, where you choose **Use my existing account**. After the new account has joined a household, it can no longer be removed this way, and Tendo never merges accounts.

## What signing in with an identity provider does not do

- It does not make anyone an administrator.
- It does not add anyone to a household without an invite link from an administrator; see [Household members and invitations](household-members.md).
- It does not use an email address that the identity provider has not verified, and an administrator cannot set your email address.

## Messages you may see

| Message | What to do |
| --- | --- |
| This sign-in can't be connected automatically … | The provider's email address belongs to a Tendo account that already uses a different sign-in from this provider, so Tendo did not connect or create anything. If that is your account, sign in with your Tendo password. If you don't have a Tendo account yet, ask your household administrator for an invite link. |
| This sign-in is already connected to a Tendo account. Sign in with your password instead. | While you were finishing, this sign-in was connected elsewhere, for example in another tab. Start again. |
| This sign-in attempt has expired. Sign in again to continue. | **Finish signing in** timed out, was completed in another tab, or had too many wrong passwords. Select **Sign in with …** again. |
| You're signed in, but your email address wasn't saved to this account. | Another account already uses that address. The sign-in is connected and keeps working; only the address was not saved. |
| That invitation is no longer valid. | You are signed in, but the invite had expired, was revoked, or was already used. Ask an administrator for a new link. |
| Sign-in was cancelled. | Try again, or use your password. |
| That sign-in attempt expired or was already used. / That sign-in attempt is no longer valid. | Start again: select **Sign in with …** on the sign-in screen. |
| You signed in or out in another tab while this was in progress. | Start again in one tab. |
| … can't be reached right now. | The identity provider is unavailable. Use your password. |
| This request is no longer valid. Restart the connection from the app. | The connection request expired after 5 minutes, was already answered, or was opened in another browser. Start connecting again in the AI app. |
| Can’t connect this app | The app's request could not be used: it is not registered with Tendo, its return address does not match, it sent something Tendo cannot use, or there were too many attempts. Follow the sentence under the heading, then start again in the app. |
| Other sign-in options couldn't be loaded. | Tendo couldn't check for the **Sign in with …** button. Choose **Try again**, or use your password. |
