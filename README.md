# Omexi

Omexi has a Windows desktop client built with Electron, using the existing website and shared chat backend. It includes native window controls, a system tray icon, a single running instance, saved window position and server address, and connection recovery. Closing the window keeps Omexi in the tray; choose **Quit Omexi** from the tray menu or press **Ctrl+Q** to exit.

## Run the desktop app

On Windows, double-click `launch-desktop.cmd` in the project folder, or run it from PowerShell or Command Prompt:

```powershell
.\launch-desktop.cmd
```

The launcher installs missing dependencies, starts the local backend if it is not running, and opens the desktop app. It uses the local `.tools/` runtime or Node.js from your PATH. A recent Node.js LTS version is required if neither is available. Only the backend process started by the launcher is stopped when the desktop app exits. This launcher does not use PowerShell scripts or change your execution policy. The original `launch-desktop.ps1` is also available on systems that allow PowerShell scripts.

Alternatively, with Node.js and npm on your PATH, from the project root:

```powershell
npm install
npm --prefix server install
npm run dev
```

The existing `server/.env` supplies the backend configuration. For a new checkout, create it with a random `SESSION_SECRET` of at least 16 characters; SMTP is optional. The app opens `http://localhost:3000` by default and follows `PORT` in the backend configuration when started with `npm run dev`.

Use the **Connection** button or **Ctrl+,** to change servers. Successful addresses are saved locally. Hosted servers require HTTPS; HTTP is allowed for `localhost`, `127.0.0.1`, and `::1`. `OMEXI_SERVER_URL` can override the address at launch. The server must serve the frontend, `/api`, and `/ws` on the same origin.

`npm start` opens only the desktop client, so the backend must already be running. An installed client also needs a running local backend or a hosted Omexi server. The client installer excludes the backend, databases, `.env`, and development files. Your current server session cookies remain session-only; this version does not promise sign-in across app restarts.

## Build the Windows installer

From the project root:

```powershell
npm run dist
```

The installer is written to `dist/Omexi-Setup-<version>.exe`, using the version in `package.json`. `npm run pack` builds an unpacked application in `dist/win-unpacked/`. Builds are unsigned until a Windows signing certificate is configured. The build extracts its intermediate NSIS uninstaller as data using electron-builder's own reader, so it does not need to execute generated unsigned installer helpers. The builder version is pinned for this internal API. Automatic updates, voice/video calls, and native message notifications are future work.

## Desktop validation

```powershell
npm test
npm run test:desktop
npm run test:app
npm run test:groups
```

The first command checks address restrictions, configuration persistence, frontend syntax, and WebSocket reconnection behavior. The second launches a real Electron window against a temporary test server and checks renderer isolation, connection settings, tray behavior, offline recovery, and saved configuration. The third uses the real frontend and backend with temporary accounts and databases to verify sign-in and notes. Both app tests use isolated temporary desktop profiles.

The groups test exercises creating and opening groups, the card settings, layer selection/order/visibility/locking, Undo/Redo, saving and reloading designs, cancelling changes, resetting one draft, and sending a group message. It uses separate temporary accounts and databases.

## User settings

**Account** groups Profile and Security. **Appearance** groups Messages, Profile backgrounds and Mentions. **Privacy** groups Friend code and Blocked users. On a narrow screen, use the Settings menu to switch sections.

A dot beside a section in the sidebar marks unsaved edits. Profile and appearance drafts stay in place as you move between sections. Use **Save changes** or **Discard** to apply or reset all of them together. Security and friend code actions use their own controls and take effect immediately.

Under **Appearance → Messages**, choose **Glass** to see the chat background through a lightly tinted message. The text adapts to the background. Under **Appearance → Profile backgrounds**, choose **Member row** to customise the entire row behind your avatar, name and status in group and server member lists.

## Friends, invites and menus

Open **User settings → Privacy → Friend code** to create, copy, replace or turn off a reusable 12-character code. Anyone with the code can become your friend immediately through **Friends → Add friend → Friend code**. Replacing or turning off the code invalidates the old one and keeps your existing friendships.

To prevent someone from using your code, enter their user ID or search by name under **Privacy → Blocked users**. Search suggestions come from your friends, requests, direct messages, groups and servers. Blocking a code user still allows ordinary friend requests.

With invite permission, choose **Invite** from a group card or chat, or use a server channel's invite icon or right-click menu. Copy the code and share it with the recipient, who can choose **Join** under **Add group** or the server **+** button. New group and server invites contain eight case-sensitive letters and digits. Existing codes continue to work.

Right-click a server, channel or person for actions beside that item. Right-click an empty part of a chat for conversation actions, including **Jump to latest**. A message has its own menu. Keyboard users can open a focused item's menu with **Shift+F10**, move with the arrow keys, and close it with **Esc**.

## Mentions

Type `@` to find someone in the conversation. Use the arrow keys and Enter or Tab to select a name. Start with `!@` or choose **Silent** to link a profile without pinging anyone. You can also right-click a member or message author to insert either kind of mention.

The saved text uses `<@userID>` for a ping and `<!@userID>` for a silent mention. Both open the person's profile. Code stays literal. Pings are visual. To add a background to messages that ping you, turn on **User settings → Appearance → Mentions → Highlight messages that ping me** and choose a colour. This setting starts off and only affects your own view.

## Group and server roles

Owners can switch to **Roles** inside group or server settings. Tabs keep drafts while the panel stays open. A dot marks each section with unsaved edits. Use the save controls in that section, or close settings and choose **Discard & close** to drop all pending edits.

Every member automatically has **Everyone** at priority 0. Its permissions are editable. Its name and priority are permanent. **New role** picks the lowest free priority from 1 to 255, including gaps in unsaved edits. You can change the number, and both role lists immediately sort from highest to lowest. Each group and server has its own 256 slots, including Everyone.

Switch between roles to edit several at once. Dots mark unsaved drafts, including new roles. You can swap priorities as long as they are unique when you finish. **Save changes** applies all drafts together. **Discard all** resets them. **Remove draft** drops only the selected new role. Closing the editor asks before discarding pending edits.

Choose a solid colour or a two-colour gradient with an angle from 0° to 359°. Both colours must be opaque. Open **Role icon** to pick one of 12 icons or clear the current one. The closed picker shows your selection. Member lists show a badge for the highest-priority role with a colour or icon, falling back to Everyone if it has a style. A badge does not affect permissions.

| Switch | Effect |
| --- | --- |
| ✕ Deny | This role gives no grant for the action. Any grants from other roles still apply. |
| / Inherit | Follow Everyone as it changes. On Everyone, this leaves the permission off. |
| ✓ Allow | Grant this permission to members of the role. |

For example, to create a read-only group with selected writers, leave **Read messages** on for Everyone and switch off **Send messages**. Create a Writers role, allow **Send messages**, then apply the change. Open **Members** and tick the people who should be able to post. Assignments save immediately. A higher-priority denial cannot cancel a grant.

Roles can control reading, sending, replying, attaching code, pinging members, editing or deleting one's own messages, and sharing invites. Reading is required for chat actions. Sending is required for new replies and code attachments. Silent mentions remain available without ping permission. Servers also have separate create and delete channel permissions. The owner keeps all permissions. Only a message's author can edit or delete it individually.

## Server rules and moderation

Select **Rules** beside **Overview** in the channel list or **Server rules** at the beginning of a channel. Everyone sees the same read-only page. Owners edit their own server’s rules in **Server settings → Rules**.

- Select **Text box** or **Code block** to insert a box near the selection. Existing paragraphs and code examples open in their own boxes. Select text to apply **bold**, *italics*, strikethrough or inline code. You can align each text box independently.
- The canvas is 48 square cells across. Drag a header or its grip to move a box. Use the right edge for width, the bottom for height or the corner for both. The width menu shows cells and percentage. A box 42 cells wide fills 87.5% of the canvas. **Auto height** lets text determine the height again. Fixed-height messages scroll if their content needs more room.
- **Duplicate** preserves the original size, checks for space in the same row starting on the right, then tries lower rows. **Arrange** resets manual positions and resizes all boxes into one, two or three columns in reading order. The last row shares its available width equally. Use **Undo** to restore the old layout.
- In **Preview**, drag the formatted text or a code block’s heading to move a message. Resize it with the same handles. The changes stay in your draft until you save. On narrow screens, the canvas can scroll horizontally and wrapping text can push boxes below it down to keep them readable.
- Choose plain text, HTML, CSS, JavaScript or Python for a code block. **Import** copies the code and language from a draft in the current channel or a message in this server. Captions and side notes stay in chat. Later changes to the original message leave the example intact.
- Use **Undo** and **Redo** to try out changes. **Preview** shows the member view. **Save changes** publishes the layout and updates the open rules page. Empty boxes are left out. Rules allow 4,000 characters of text and formatting, 8,000 per code block and 36,000 overall.

In **Server settings → Members**, search by name or user ID, then open **Filters** to combine a role, a local join date range and minimum or maximum message counts. Both dates are inclusive. Role filters match all assigned roles, including those below the highest one. Use **No extra roles** to find members with only Everyone and a maximum of **0** to find members with no remaining posts. Sort by join date or message count. The list uses the latest join date and only counts messages still in this server. It’s available to owners and moderators with member action permissions.

To delegate, go to **Server settings → Roles → Member moderation**. Each of the five permissions starts off. Grant only the ones you want, save the role, then assign it to members. The owner always has access. A moderator needs the relevant permission and a higher role priority than the member they act on. Nobody can moderate the owner.

Right-click a member or one of their messages and choose **Moderate member**, or search for the person in **Members**.

| Permission | What it allows |
| --- | --- |
| Warn members | Send a private warning in this server. It stays visible to the recipient until acknowledged. |
| Time out members | Pause sending and editing in every channel for 1 minute to 28 days. Timeouts survive leaving and rejoining. |
| Kick members | Remove someone and their role assignments. A valid invite can bring them back. |
| Ban members | Remove someone and block every invite to this server. Lifting the ban allows them to rejoin. |
| View moderation log | Review actions, reasons, times and the moderators involved in **Activity log**. |

The owner, the moderator who issued a restriction, or a more senior moderator can reverse it with the relevant permission. The server checks priority at the time of the action and the issuer's current priority. Only authors can edit or delete their own individual messages.

Warnings and timeout reasons are visible to the recipient and people with access to **Activity log**. Ban reasons also appear in **Bans** for those who can manage bans. The log includes rule changes, but does not copy chat messages.

## Server channels and Overview

Owners and members with the corresponding permission can use **+** beside **Text channels** to add a channel. Right-click a channel or open its **…** menu to delete it. Confirming deletion permanently removes its messages and invalidates its invites.

Every server has a permanent **Overview**. It opens when there are no channels left. The server owner can use the settings gear beside the server name to choose which statistics members see and customise the background shared by Overview and Rules.

Hover, focus or tap a statistic to see your own activity. **Members** counts your friends in this server, and **Online** counts how many of those friends are online. **Messages** counts your remaining messages and **Channels** counts the channels containing at least one of them. The server creation date shows when you most recently joined. Use the refresh button for a new snapshot.

## Groups and card appearance

Group cards show their details and **Open group**, **Invite**, and **Favorite** actions directly. Group owners also see **Settings**. Favorites are saved for the current account on this device and appear only in **Favorites**. A group description appears below the artwork with the other group details. A group can have up to 50 members, including its owner. Each account can belong to at most 20 groups across creation and joining. Existing memberships are kept if an account or group was already over its limit.

Use the panel buttons beside the chat heading to slide the DM list and the right panel out of view. The server rail stays visible. The right panel shows members in a group chat, the profile in DMs and Notes, and online friends, offline friends, and requests in Friends. The Groups list has a DM list button beside its heading.

Open a card's **Settings** button. **Details** shows the group banner, icon, and name above the media controls and **Edit card layout**. **Appearance** controls the group’s chat history background, including the direction of gradients and lines. A toolbar appears when details, images, or the chat background have pending edits. Use **Save changes** to save them or **Discard** to restore the saved settings.

The card editor shows a front-to-back layer list, a live preview, and properties for the selected visible layer. Open **Templates** to start with Terracotta, Harbour, After Hours, or Field Notes and edit the result. The editor and card previews use the same 192 by 40 stud grid. Layers keep their size as you drag and can extend past the artwork edge until the point you grabbed reaches it. Use the handles to resize and the layer list to show, hide, lock, or reorder layers.

Card layout changes stay in a draft until **Save changes**. **Cancel** discards the draft. **Reset layout** resets the current draft. Undo/Redo is available from the toolbar or **Ctrl+Z** / **Ctrl+Shift+Z** while a text field is not being edited. Styling controls are grouped in expandable sections.

Use **Aa** next to Send to wrap selected text in bold, italic, strikethrough, or inline code. With no selection, the cursor moves between the markers so you can type immediately. Choose **Reply** from the message menu on up to four messages. Each reply has its own preview and remove button. The quotes appear side by side after sending. Select one to focus and highlight its original message when it is loaded. The message menu also offers **Copy text** and copy actions for stored message and author IDs. Only the author can delete a message.

Use **+ → Attach code block** to insert code after the current line. The same composer lets you write above and below it. Use the small **+** beside the code to open a side note where the alignment leaves space. Click another section or use Tab to move between them. At the start of a section, press **↑** to move up. At the end, press **↓** to move down. Use **←** at the start of the right note or **→** at the end of the left note to cross between two open notes. A closed side note keeps its text and is included when you send. If a new alignment or full width removes a side, its note moves into the text below the code. Click the percentage to cycle through 25%, 50%, 75%, and 100%. Hover over the draft code or focus it with the keyboard to preview the full block.

In **User settings → Account → Profile**, crop an avatar to a square or a banner to 4:1. Use **Corner radius** to shape the avatar from a square to a circle. The preview updates before you choose **Save changes**. A GIF avatar shows a still frame in chat and animates when you hover over its message cluster. Under **Appearance → Messages**, drag the divider to compare the saved surface and colours with the draft. The custom colour picker opens from the swatches in message appearance, group backgrounds, and the card editor.

The same image editor handles profile images, group artwork and server icons. Choose a file, paste it, drop it into the editor or import a supported image URL. The editor checks the final size locally and shows a red outline if the upload would exceed 4 MB. Reduce the crop area or resolution to fit. GIFs keep their animation.

For smaller profile and group images, the default shares the original image and stores its crop so you can adjust it later. Select **Save only the crop** to keep everything outside the crop rectangle off the server. Larger files and server icons use only the cropped image.

## Backend setup

From `server/`:

```bash
npm install
npm run dev
```

Create `server/.env` and set `SESSION_SECRET` to a random value of at least 16 characters. SMTP is optional; if SMTP is not configured, OTPs are logged to the server console in dev.

## Frontend setup

The backend already serves the `frontend/` directory. Open `http://localhost:3000` in a browser after starting the server; `/api` and `/ws` use the same origin.

If you use a separate frontend server, proxy both `/api` and `/ws` to the backend. Simply opening the HTML files directly will not work.

## Hosted deployment

Deploy the repository with the root `Dockerfile` as one service. Attach a new persistent volume at `/data` for the account and session databases. Omexi creates the schema on its first start. Set a generated `SESSION_SECRET` in your host's environment and expose the service over HTTPS. If exactly one trusted proxy terminates HTTPS in front of Omexi, set `TRUST_PROXY_HOPS=1` so the app can issue secure cookies and resolve client IPs. The host can supply `PORT`, which defaults to `3000`.

The same HTTPS address works in the browser and the desktop app's **Connection** settings. Registration works without an email service. Account recovery uses the optional SMTP settings on a host that supports outbound SMTP. To let one account publish shared group card templates, set `TEMPLATE_DEVELOPER_USER_ID` to its numeric user ID after registration.

## OTP behavior (dev)

When SMTP is not configured, the backend logs OTPs to the console:

```
[DEV] OTP for user@example.com: 123456
```

## Notes

- Passwords are stored as Argon2id hashes in SQLite (sqlite3 driver).
- Sessions are managed with HTTP-only cookies.
- Recovery endpoints return generic responses to avoid account enumeration.
