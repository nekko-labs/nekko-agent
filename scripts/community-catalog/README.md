# Community plugins for Nekko Agent

Plugins made by people outside Nekko Labs. Nekko Agent reads `index.json` here and shows them in **Plugins**, marked **Community**.

Nekko Labs checks that a plugin's files are the ones its author listed. It doesn't check what they do. Each plugin shows how much it can do before you install it: see [Plugins](https://nekkoagent.com/docs/plugins).

## List your plugin

You need a plugin in a public GitHub repository of your own account. [Build a plugin](https://nekkoagent.com/docs/build-a-plugin) shows how to make one.

1. Commit the version you want to list, and copy the full commit id.
2. In a checkout of [nekko-agent](https://github.com/nekko-labs/nekko-agent), print its release:

   ```sh
   cargo run -q -p nekko-plugins --example catalog_release -- <your plugin's folder> <commit id>
   ```

3. Open a pull request here that adds your plugin to `plugins` in `index.json`:

   ```json
   {
     "id": "com.example.my-plugin",
     "author": "your-github-name",
     "source": { "repo": "your-github-name/my-plugin", "path": "plugin" },
     "description": "What it does, in one line.",
     "categories": ["panels"],
     "added": "2027-01-15",
     "license": "MIT",
     "releases": [ { "version": "1.0.0" } ]
   }
   ```

   The release is what step 2 printed. Leave `path` out when `nekko.json` is at the top of the repository.

Categories: `themes`, `languages`, `panels`, `skills`, `connectors`, `layouts`. A `preview` and up to 8 `screenshots` are files of your plugin (png, jpeg or webp, 2 MB each).

## Update it

Add the new release first in `releases` and keep the older ones. A version that is listed never changes: raise `version` in `nekko.json` instead.

## What the check looks at

- `author` is the owner of the repository, and the account that opens the pull request. A repository of an organisation can't be listed yet.
- You change only your own plugins.
- The files at the commit are the ones listed, and the id, version, level and permissions are the plugin's.
- The repository is smaller than 60 MB.
- The id is yours: a domain you own, backwards. Ids that start with `nekko.` are refused.

A pull request that passes still waits for someone at Nekko Labs to merge it.

## Report a harmful plugin

[Report it privately](https://github.com/nekko-labs/nekko-agent/security/advisories/new), not in a public issue. Nekko Labs can stop a plugin on every computer that has it.
