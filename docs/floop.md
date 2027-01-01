# Floop tasks

[Floop](https://github.com/nekko-labs/floop) is a work tracker where a team and its AI agents keep their work in two separate streams. Nekko Agent can read your Floop tasks and work on them as its own agent.

## Show your Floop tasks

### With Hypergate (no key)

If [Hypergate](https://hypergate.app) runs Floop for you, there is nothing to copy:

1. In Nekko Agent, open **Connectors** and connect **Hypergate** (under Gateways), if it is not connected yet.
2. Find **Floop** and press **Connect**. Nekko Agent uses Hypergate's Floop sign-in, and the row says **Through Hypergate** with your name.

Your open tasks then appear in **Next up** and the Agent Monitor's **Tasks** section. Disconnecting Floop in Nekko Agent leaves it signed in inside Hypergate.

### With a key

Press **Use a key** beside Floop's Connect, then:

1. In Floop, open **Settings → Agents**, add an agent for Nekko Agent (or use the existing `nekko-agent`), and create an **API token** for it.
2. In Nekko Agent, open **Connectors**, find **Floop**, and enter your Floop server URL (for example `https://your-team.fly.dev`) and the token.
3. Your open Floop tasks appear in the Agent Monitor's **Tasks** section and can be pulled into a chat's context.

The server URL must use https (a Floop running on `localhost` is the exception).

## Let the agent update tasks

With Hypergate connected, the agent already has Floop's tools through the gateway, and Next up can mark a Floop task done or add a note once you turn on updates for Floop in its menu. Without Hypergate, the connector only reads. To let Nekko Agent claim tasks, post progress and finish them, add Floop's MCP server:

1. Install the Floop CLI from the Floop repository (`npm install -g ./packages/cli`).
2. Save the agent's token as a profile: `floop login --profile nekko-agent --url https://your-team.fly.dev --token flp_…`
3. In Nekko Agent, open **Settings → MCP servers** and add a server with the command `floop` and the arguments `mcp --profile nekko-agent`.

The agent then gets tools to find its next task, start it, leave notes, finish it, or hand it to a person with a question. Every call goes through your normal approvals, and Floop records each change under the agent's name.
