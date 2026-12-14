# IDE

Nekko laid out like the editor you code in. Two themes: **IDE Dark** and **IDE Light**.

Each theme sets a calm grey palette with a blue accent, a mono font, square corners, compact
spacing and flat panes, and names the built-in **editor** arrangement:

- chats open as tabs across the top of the Agents page;
- the message box is a panel docked at the bottom of the chat;
- the status bar shows the branch, folder, model, context used and CPU.

These are Nekko's own parts, so this is a Style plugin: it runs no code. After installing it, pick a
theme in Settings › Look and layout, under **From plugins**. Your own choices in Look and layout
(open chats, message box) and in What shows (status bar) still win over the arrangement, and
picking another theme or turning the plugin off puts back what you had: nothing of the plugin is
written into your settings.

| | Dark | Light |
| --- | --- | --- |
| Background | `#1e1f22` | `#ffffff` |
| Accent | `#4d9df8` | `#2f6fdb` |
| Second accent | `#c792ea` | `#8a3fd1` |

Every text colour is checked for contrast against the backgrounds it sits on (see
`plugins/README.md`). MIT licensed.
