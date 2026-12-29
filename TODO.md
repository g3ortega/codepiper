# To do

Finished work is in the [changelog](CHANGELOG.md). Questions that need a measurement first are in [open questions](docs/architecture/enhancements.md).

## Dashboard

- [ ] Virtual scrolling for long session lists, if pages are not enough
- [ ] Test settings, terminal, dialogs and the workflow editor with a screen reader

## Sessions

- [ ] Limit the folders that a session can write to
- [ ] Block patterns for `.env`, secrets and credentials

## Releases

- [ ] Docker image
- [ ] Rehearse the next release and check the published files
- [ ] npm trusted publishing instead of `NPM_TOKEN`

## Tests

- [ ] End-to-end tests with a real Claude Code (needs API billing)
- [ ] A signed-in OpenCode session on each platform, with the versions that work
- [ ] Load for hours with a realistic mix of sessions

## Performance

- [ ] tmux control mode instead of reading the screen with `capture-pane`
- [ ] Measure tmux CPU and process counts with busy and idle sessions on Linux and macOS
- [ ] Connection pooling for many sessions
