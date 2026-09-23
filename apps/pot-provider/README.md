# ClipForge PO Token provider

Deploy this Dockerfile as a private Railway service. Do not generate a public
domain for it. Configure the worker with:

```text
YTDLP_POT_PROVIDER_URL=http://<private-domain>:4416
```

The image is pinned to the upstream `bgutil-ytdlp-pot-provider` 2.0.0 release.
