> [!NOTE]
> **Wait timeout reminders — opt-in, advisory, and ready to try.** This fork appends a short tiered reminder after fruitless waits in the official `job_output(wait: true)` and `wait_agent` primitives. It does not block, shorten, or replace waiting; it is disabled by default.
> 等待超时后的分级提醒：默认关闭，只提醒、不拦截，现已可下载试用。
>
> - **Try it / 下载试用:** [TRY.md](TRY.md) — prebuilt Windows Desktop installer for `0.4.0-rc.1` plus source-run steps. Direct download: [dsh-wait-reminders-desktop-0.4.0-rc.1.zip](release/dsh-wait-reminders-desktop-0.4.0-rc.1.zip) (`SHA-256 3633116afc3da70cd75bfd112f64ecd74c298dc84d2b0c816672e02f3b025a07`).
> - **Read the story / 由来:** [WAIT-TIMEOUT-REMINDERS.md](WAIT-TIMEOUT-REMINDERS.md) — from immutable facts and set algebra to a small on-the-spot reminder.
> - **Source branch:** [`feat/wait-timeout-reminders`](../../tree/feat/wait-timeout-reminders) (`ef02e42e`)
> - **Discussion:** [deepseek-ai/deepseek-harness #16738](https://github.com/deepseek-ai/deepseek-harness/discussions/16738)

# DeepSeek Harness

English | [中文](README.zh.md)

DeepSeek Harness (`dsh`) is an open-source agent harness developed by [DeepSeek AI](https://deepseek.com).

It is built on an **everything-is-a-plugin** architecture and powered by [Cordis](https://github.com/cordiverse/cordis), whose design is described in [_A Programming Paradigm for Spatiotemporal Composability_](https://arxiv.org/abs/2608.25512).

Documentation: [https://deepseek-harness.github.io/deepseek-harness/](https://deepseek-harness.github.io/deepseek-harness/)

## Developer preview

DeepSeek Harness is in _developer preview_ and iterating rapidly. **THERE WILL BE COMPATIBILITY-BREAKING CHANGES.**

Review the [safety notice](SAFETY.md) before running the project.

## Run

### Run from `npm`

Install `Node.js`, then run:

```sh
npx @deepseek-ai/dsh web
```

The command starts the Web UI at `http://127.0.0.1:3080` by default and opens it in the default browser for a local launch. An SSH launch only prints the host URL because the SSH client or editor owns the local forwarded address. Pass `--no-open` to run the server without opening a browser. See [Web UI guide](docs/user/guide/index.md).

### Run from source

To run from a repository checkout:

```sh
git clone https://github.com/deepseek-ai/deepseek-harness.git
cd deepseek-harness
pnpm install
pnpm run build
pnpm dsh web
```

`pnpm run build` prepares the repository artifacts. `pnpm dsh web` uses those built artifacts without rebuilding.

## Community and support

- Submit feedback or bug reports through [GitHub Discussions](https://github.com/deepseek-ai/deepseek-harness/discussions).
- Add the [`dsh-plugin`](https://github.com/topics/dsh-plugin) topic to your plugin repository for discoverability.
- Join <a href="https://discord.gg/4MrtZUhpxg">DeepSeek Harness Discord community</a>.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).

## Development

Start with the [development guide](docs/development.md) and [architecture documentation](docs/architecture.md).

`pnpm run dev:web` builds, serves, and rebuilds client bundles on source edits in one terminal, and `make help` lists the matching Make targets for Web and Desktop; the guide's application commands section owns the full table.

For agents, follow [AGENTS.md](AGENTS.md).

## Citation

```bibtex
@misc{deepseek-harness2026,
  title={DeepSeek Harness: Everything is a Plugin},
  author={DeepSeek-AI},
  year={2026},
  publisher={GitHub},
  howpublished={\url{https://github.com/deepseek-ai/deepseek-harness}},
}
```

## License

[MIT](LICENSE)

Third-party dependencies and their licenses are disclosed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
