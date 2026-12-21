# Open GenUI Protocol handoff

The /events entry validates envelopes without loading a renderer. The /tree entry indexes typed nodes and applies nested patch batches on a clone. The default DOM example remains a flat list.

## Start here

Read [requirements](REQUIREMENTS.md) and [architecture](ARCHITECTURE.md). Exercise `patchTree(root, patches)` before changing the implementation.

A price changes while a user edits a field. Preserve the local draft and focus. Reject a batch if its last operation targets a missing node.

## Next change

Validate event size and revision before mutation. Reject duplicate IDs, out-of-range inserts and replacement ID changes. Check that failed patches do not mutate the root.

See [the roadmap](ROADMAP.md) and [verification steps](TESTING.md). Record the commit, operating system, exact command and any unverified case when handing work to the next maintainer. Pass only public, reproducible examples between projects.

## Related library

[Open Resumable Chat Stream](https://github.com/phil8-li/open-resumable-chat-stream) — Frame replay and surface revisions are independent ordering rules.
