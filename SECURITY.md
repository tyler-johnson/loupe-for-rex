# Security Policy

## Supported Versions

Loupe for Rex is currently in active early development. Security fixes are applied to the `main` branch and the latest release.

## Reporting a Vulnerability

Because Loupe serves local workspace files via Wails asset middleware, interacts with local and remote Rex sessions, and registers a `loupe://` URL handler, we take security issues seriously (especially path traversal, arbitrary command execution, or cross-origin leaks).

**Please do not report security vulnerabilities in public GitHub issues.**

Instead, please report them privately using one of:

1. **GitHub Private Vulnerability Reporting** via the **Security** tab of this repository (preferred), or
2. Email **tyler@tylerjohnson.me** with the subject `[Security] Loupe for Rex: <short summary>`.

Please include:
- A clear description of the vulnerability and its potential impact
- Steps to reproduce or a minimal proof of concept
- Your OS and Loupe/Rex versions

You can expect an initial acknowledgment within 3 business days.
