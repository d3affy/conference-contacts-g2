# Mobile Onboarding Implementation Plan

> **For agentic workers:** Use superpowers:executing-plans to implement each task. Track verified steps with the checkboxes below.

**Goal** — Give new Telegram users a useful first question based on their calendar and the projects or goals they choose to share.

**Architecture** — Store onboarding progress and public profile sources per account. Reuse calendar OAuth, the profile preference fields, public URL reading, and the chat composer. Keep imported details attached to their source so removal also removes them from personalization.

**Tech stack** — TypeScript, Fastify, PostgreSQL, the shared BeforeHi frontend.

**Spec** — The approved mobile flow in this chat has calendar first, then source buttons and optional dictation before the first question. Both steps can be skipped.

## Account state and sources

- [x] Add API tests for stage progression, account isolation, public portfolio ingestion, removal, and GitHub OAuth with a synthetic provider response.
- [x] Implement migration 8, `GET/PATCH /profile/setup`, public source import and removal, and the GitHub connect and callback routes. Return a short project summary and keep GitHub tokens out of persisted data.
- [x] Verify upgrades preserve returning accounts and the first question can use enabled sources through the existing preference reader.

## Two-step mobile flow

- [x] Test first-question selection with a calendar event, a goal without an event, and no input.
- [x] Add calendar and project views in the shared Mini App, reuse the source sheet and voice composer, and present one editable first question. Preserve setup progress and saved profile details across OAuth and reloads.
- [x] Verify the skip path, link paste, delayed sync, and a returning account in local preview. Run the full tests, server type check, and production build.
