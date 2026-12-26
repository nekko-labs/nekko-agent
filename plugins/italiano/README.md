# Italiano

Nekko Agent in Italian: the pages, the menus, the tray and the notifications. It is a Style plugin:
one file of words, `it.json`, and no code.

Installing it from **Plugins › Languages** switches the app to Italian. After that, the language is in
**Settings › General › Language** with the others. With the plugin off or removed, the app goes back to
the language of your computer, or to English.

Some texts stay in English on purpose: approvals, what a permission allows, privacy, prices, and the
sheet that installs a plugin. A text newer than this plugin shows in English too, until the next version.

To see what is missing after a change to the app:

```bash
node scripts/language-pack-texts.mjs plugins/italiano/it.json
```

MIT licensed.
