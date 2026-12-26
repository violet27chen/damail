---
title: Proxies
description: Import subscription nodes or add HTTP and SOCKS proxies and choose a connection for each mailbox
---

Some servers can't reach certain services directly, for example a server in mainland China connecting to Gmail or `chatgpt.com`. For those, add a proxy under **Settings → Proxies**. You pick the proxy feature by feature, and everything else keeps connecting directly.

## Import subscription nodes

Open **Settings → Proxies → Import subscription** and paste an HTTPS subscription URL, Clash or Mihomo YAML, a Base64 list or individual links, one per line. Supported protocols include Shadowsocks, VMess, VLESS, Trojan, Hysteria2, TUIC, HTTP, HTTPS, SOCKS4 and SOCKS5.

Each import accepts up to 500 entries and 1 MiB of content. It skips duplicates and unsupported entries, reads only the node settings and stores credentials encrypted. The subscription URL is used once. To update the list, import it again and choose a node under **Mail accounts → Edit → Proxy** for each mailbox.

The Docker image includes Mihomo. When running from source, put Mihomo on `PATH` or set `MIHOMO_PATH` to its absolute executable path. DaMail starts a local proxy on first use and shares it among mailboxes using the same node.

## Add a proxy

1. Open **Settings → Proxies** and click **Add proxy**
2. Fill in the form:

| Field | Notes |
|---|---|
| Name | A label for yourself, such as "Hong Kong proxy" |
| Type | SOCKS5, HTTP, HTTPS or SOCKS4. HTTP and HTTPS proxies must support CONNECT |
| Host and port | For example `127.0.0.1` and `1080`. When DaMail runs in Docker, `127.0.0.1` is the container itself. To reach a proxy on the host, use the host's LAN address |
| Username and password | Only if the proxy needs authentication. The password is stored encrypted; leave it blank when editing to keep it |
| Test target | **Test connection** connects to this address through the proxy. The default is `imap.gmail.com:993`; change it to the server you need |

3. Click **Test connection**, then save once it succeeds

Accounts that use a proxy reconnect automatically after you edit it. If you delete a proxy, those accounts switch to a direct connection.

## Where to use it

| Use | Where to select it | What goes through the proxy |
|---|---|---|
| Sending and receiving mail | Edit mailbox → **Proxy** | IMAP, SMTP, Microsoft Graph and OAuth token refresh |
| Gmail / Microsoft authorization | **Settings → OAuth apps** → **Proxy** | Token exchange with Google or Microsoft during authorization. New mailboxes authorized this way use the same proxy by default |
| AI client sign-in | **Settings → OAuth settings** → **Proxy** | Fetching client metadata documents and keys for clients such as ChatGPT. Only the site of the client ID is accessed |
| Update checks | The `UPDATE_CHECK_PROXY_ID` environment variable | Reading the latest release from `api.github.com` |

:::note[What doesn't use the proxy]
- **AI model APIs:** calls to Claude or OpenAI-compatible APIs go out directly. If the server can't reach them, use a provider or relay it can reach in [Models](/docs/ai/models/)
- **Notifications:** Bark, WeCom, DingTalk, Feishu, Telegram and webhooks connect directly
- **Incoming traffic:** the web app, MCP and REST API are reached by others, so the proxy doesn't apply. AI assistants need a public HTTPS address for DaMail; see [AI assistants](/docs/assistants/#where-to-run-the-server)
:::

## Troubleshooting

**The test says the proxy refused the connection.** Check the host and port. In Docker, don't use `127.0.0.1`. Use the host's address, or run the proxy in the same Docker network and use its service name.

**The test passes but the mailbox still can't connect.** Make sure the proxy is selected and saved in the mailbox settings. For Gmail accounts authorized with OAuth, also select the proxy under **OAuth apps**, or authorization and token refresh will fail.
