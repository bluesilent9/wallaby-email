# Dot Compose Bridge

Open an **unsent HTML draft** in Betterbird or Thunderbird from a local command. The bridge is designed for a workflow where a ChatGPT Dot prepares a message and Codex on your computer hands it to your mail client. You review the draft and send it yourself.

It fills From, To, Cc, Bcc, subject and HTML body. It matches From to one existing mail identity and keeps that identity's normal signature. It does not read mail, send messages, collect credentials, or connect to IMAP. There is no cloud service or TCP listener.

## Try the extension

1. [Download Dot Compose Bridge 0.1.1](dist/Dot-Compose-Bridge-0.1.1.xpi?raw=true).
2. In Betterbird or Thunderbird, open **Add-ons and Themes**, then the gear menu and **Install Add-on From File**. Select the XPI.
3. Open **Dot Compose Bridge** from the toolbar or extensions menu. The popup has one checkbox, **Enable local Codex bridge**. Leave it off until the companion below is registered.

The add-on targets Thunderbird-compatible clients version 128 or later. Live compose was tested on Betterbird 140 ESR on Kubuntu, including different From identities, To and Cc. Other clients and packaging formats have not been tested. Version 0.1.1 renames the tested 0.1.0 preview and removes its temporary test controls. It keeps the same add-on ID and compose protocol.

## Connect a local caller on Linux

The XPI does not register the native host. For a native installation, copy `native/bridge.py` to a directory only your user can modify, make it executable, and copy `native/jack_compose.json.example` to `~/.mozilla/native-messaging-hosts/jack_compose.json`. Replace the example `path` with the absolute path to that executable. Keep the `allowed_extensions` entry unchanged.

For the tested Betterbird Flatpak configuration, keep `flatpak-bridge` and `bridge.py` together instead and point the manifest's `path` to the executable wrapper. That wrapper uses Betterbird's existing per-user app runtime directory for the shared socket. This requires that your package can already see the manifest and execute the helper. Do not relax an application's sandbox or grant arbitrary host execution to make it work.

Enable **local Codex bridge** in the extension popup. With the mail client open, pass newline-terminated JSON on standard input to the same registered executable with the `request` argument. For example:

```sh
printf '%s\n' '{"op":"ping"}' | /path/to/bridge.py request
printf '%s\n' '{"op":"compose","from":"sender@example.net","to":[],"subject":"Unsent test","html":"<p>Hello.</p>"}' | /path/to/bridge.py request
```

Use the wrapper instead of `bridge.py` for the Flatpak configuration. If the response is not confirmed, check for a compose window before retrying. The local caller must run as the same OS user. Turn off the bridge in the popup when not using it.

## Build from source

The XPI is a ZIP archive of readable JavaScript, HTML, JSON and Python. Rebuild it from the repository root:

```sh
mkdir -p dist
rm -f dist/Dot-Compose-Bridge-0.1.1.xpi
zip -X dist/Dot-Compose-Bridge-0.1.1.xpi manifest.json compose.js background.js popup.html popup.js README.txt native/bridge.py native/jack_compose.json.example native/flatpak-bridge
unzip -t dist/Dot-Compose-Bridge-0.1.1.xpi
```

Dot Compose Bridge is an independent project, not an official OpenAI or Mozilla integration. See the [Wallaby Suite landing page](https://bluesilent9.github.io/wallaby-suite/) for related tools.
