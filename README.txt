Wallaby Email V1

Linux add-on for Betterbird. It connects local tools to Betterbird's mail,
calendar and address book. A fresh installation has the local bridge
disabled. Existing installations preserve the bridge preference and add-on ID.

Install or upgrade
------------------
In Betterbird, open Add-ons and Themes, open the gear menu, then choose
Install Add-on From File and select wallaby-email-v1.xpi. Review the add-on
permissions. Disable the bridge or close Betterbird before updating the
registered native helper from native/bridge.py. Keep the existing host name,
helper path, allowed add-on ID and profile. The bundled native registration
example uses a placeholder path. Use Betterbird's normal native-messaging
registration and the bundled Flatpak wrapper when applicable.

Local use
---------
With the bridge enabled in Wallaby Email preferences, send a single
newline-terminated JSON request to the native helper with argument request.
For example, printf '%s\n' '{"op":"ping"}' | ./bridge.py request
The host binds a Unix socket under a private runtime directory. It accepts
requests from the same operating-system user only. Every program operating
as that user is within this trust boundary. No TCP listener or cloud service
is required. Disable the bridge when it is not needed.

Opening a compose or calendar draft leaves it unsent or unsaved for review.
Before requesting a send, review the exact recipients, attachments and draft,
then use the fingerprint returned by reviewMailDraft with explicit approval.
Do not automatically retry an uncertain outcome. Contact background updates
and deletions require explicit approval and the revision returned by
contactGet. Synced address books may propagate approved changes. Calendar
editing and contact photo editing use Betterbird APIs and may depend on the
Betterbird version. Review those actions in the client.

The internal add-on ID and native host registration name are retained for
compatibility with existing installations.
