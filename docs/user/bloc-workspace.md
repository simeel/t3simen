# Bloc Workspace

Open **Settings → Tools → Bloc Workspace** in the web or desktop app. Enable the panel and select a T3 MCP server for each area you use. A server can cover more than one area. Add the server under **MCP servers** first if it only exists in your agent configuration. Test the connection and confirm your own support agent ID before sending replies.

Open **Bloc inbox** or use the toolbar or command palette. You can read tickets before sending your first chat message. AI actions use the current conversation. Configure a shortcut if desired. Ctrl+Alt+B normally toggles the right panel.

## Work a ticket

Check the selected customer, site and ticket. A sender alone does not identify a club. Use a separate thread for another customer because earlier chat messages stay in the conversation.

Review the summary and draft against the latest messages. **Review and send** creates a proposal. Inspect the target, sender and text before approving. If the ticket changed, read the new messages and review your draft again. After a verified reply you can propose closing the ticket separately. If the outcome is unknown, check Bloc before trying again.

## Approval and storage

Workspace proposals wait for approval. Select each server whose agent writes T3 should hold, then restart affected agent sessions and check the server status. The guard covers calls routed through the T3 gateway. Separate provider connections, shell commands and other clients bypass it. Disable duplicate provider connections if you need all agent MCP writes routed through T3.

The server checks the customer lock and available before-values before executing. An exception applies to one proposal. A full menu replacement removes omitted items. Review the entire menu before approving.

Drafts and summaries are local to the client. The T3 environment stores customer contexts and change history. These may contain customer data. Configure history retention in Settings.
