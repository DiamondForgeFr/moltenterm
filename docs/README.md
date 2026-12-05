# Wave Terminal Documentation

> **This is Wave Terminal's documentation, not MoltenTerm's.** MoltenTerm is a soft fork of Wave Terminal. This site is
> Wave's upstream documentation, kept as it is so that merging a Wave release stays mechanical (`UPSTREAM.md`,
> "Merging a Wave release"). It is not published and MoltenTerm's releases do not ship it, and what it says about
> Wave's features, settings and website does not describe MoltenTerm.
>
> MoltenTerm's own documentation is the repository's [README](../README.md) and [MANIFESTO](../MANIFESTO.md). The two
> notes next to this file, [`browser-auth-boundary.md`](browser-auth-boundary.md) and
> [`privileged-ipc.md`](privileged-ipc.md), are MoltenTerm's own security design notes, not part of Wave's site.

This is the home for Wave Terminal's documentation site. This README is specifically about _building_ and contributing to the docs site. If you are looking for the actual hosted docs, go here -- https://docs.waveterm.dev

### Installation

Our docs are built using [Docusaurus](https://docusaurus.io/), a modern static website generator.

### Local Development

```sh
task docsite
```

This command starts a local development server and opens up a browser window. Most changes are reflected live without having to restart the server.

### Build

```sh
task docsite:build:public
```

This command generates static content into the `build` directory and can be served using any static contents hosting service.

### Deployment

Deployments are handled automatically by the [Docsite CI/CD workflow](../.github/workflows/deploy-docsite.yml)
