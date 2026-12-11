# pi-console-notify

Show `console` output from extensions and libraries as Pi notifications, so it doesn't break the input box.

```sh
pi install git:github.com/zenworr/pi-console-notify
```

No configuration. Run `/reload` or start a new session.

| Call | Shows as |
|---|---|
| `console.error()` | error |
| `console.warn()` | warning |
| `console.log()`, `info()`, `debug()` | info |

Only works in the interactive TUI. Direct writes to stdout/stderr are not captured.

## License

MIT
