# Security

Please report a vulnerability privately through [GitHub's private reporting form](https://github.com/imran9945/flakewatch/security/advisories/new), not in a public issue.
Include the steps to reproduce it and what an attacker could do with it.

Only the latest version on `main` gets fixes.

Flakewatch sends nothing anywhere. Test names and error messages are escaped before they go into a report. Error messages are stored in the history file, so if your tests print secrets, fix that first.
