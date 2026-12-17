# Wallaby Email V1

Wallaby Email connects local tools to Betterbird's mail, calendar and address book on Linux. Drafts open in Betterbird for review. Fresh installations keep the local bridge disabled until enabled in the add-on preferences.

[Download the V1 add-on](https://github.com/bluesilent9/wallaby-email/raw/refs/heads/Stable/dist/wallaby-email-v1.xpi) and see [installation and usage](README.txt). The native helper uses a private Unix-domain socket and trusts processes running as the same operating-system user. Review mail, calendar and contact actions before approval.

The add-on keeps the existing internal ID and native host name so an upgrade preserves settings. The manifest's numeric version is `1.0.0`. The XPI, native helper, and installer notes are available in the Stable branch. A publisher account and a Mozilla add-on listing are unnecessary to build the XPI locally.
