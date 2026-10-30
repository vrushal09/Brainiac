# assistant_db

All Assistant data, as JSON (nested tasks and connections fit JSON better than CSV).

```
projects.json        the project list and which sources are connected
tasks/<project>.json cached tasks per project and source
secrets.json         Slack and Plane tokens, encrypted (Windows DPAPI)
claude_work/         scratch folder Claude runs in
certs/               local https certificate (made by assistant_extra/make_cert.cmd)
```

Nothing here is committed to git. Deleting a project removes its tasks file and tokens.
