package main

// AppVersion is injected at release build time via:
// -ldflags "-X main.AppVersion=<version>"
var AppVersion = "dev"

const GitHubRepo = "tyler-johnson/loupe-for-rex"
