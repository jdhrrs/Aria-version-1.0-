# Aria – Private Companion Development Roadmap

This document outlines the phased development roadmap and architectural improvements for **Aria – Private Companion**.

## Phase 1 – Foundation
- **Server Refactor**: Modularized API routing, multi-provider model integration, and source ingestion adapters (`server/modelProviders.ts`, `server/sourceAdapters.ts`, `server/webLearner.ts`).
- **Rate Limiting & Validation**: Express IP rate limiting (`server/rateLimiter.ts`) protecting chat, search, and ingestion endpoints.
- **Robust Error Handling**: Graceful fallback strategies for model timeouts, rate limits, and unresolving DNS/IP safety guards.
- **Automated Testing**: Vitest test suite (`tests/companion.test.ts`) covering content hashing, source registries, and ingestion integrity.

## Phase 2 – Privacy & Security
- **Local Data Management**: Client-side storage isolation with auto-migration to structured v2 memory stores (`localStorage`).
- **Privacy Dashboard**: Real-time storage telemetry monitoring local memory footprint, knowledge notes, and offline status.
- **Encrypted Backups**: Password-secured JSON backup export/import ensuring 100% user-controlled data portability.
- **Granular Memory Controls**: Search filters, trust score meters, verification toggles, content deduplication, and expiration tags.

## Phase 3 – Companion Experience
- **Voice Interruption & Speech Engine**: Device and Studio TTS voices with auto-speak toggles and instant speech cancellation.
- **Avatar Micro-Expressions**: Dynamic mood-based lighting, glow, and animated VRM/portrait responses.
- **Natural Hands-Free Conversations**: Voice recognition loop for continuous dialogue.
- **Semantic Memory Retrieval**: Context-aware memory and knowledge injection matching recent conversational turns.

## Phase 4 – Extensibility & Model Providers
- **Unified Provider Abstraction**: Switch seamlessly between Google Gemini, local Ollama (`http://localhost:11434`), LM Studio (`http://localhost:1234/v1`), and custom OpenAI-compatible endpoints.
- **Portable Companion Profiles**: Export and import complete companion packs (persona, prompt, avatar settings, and memories).
- **Auto-Fallback**: Automatic fallback to secondary provider endpoints on network or connection errors.

## Phase 5 – Distribution & CI/CD
- **Documentation**: Comprehensive README and Architecture guides.
- **CI/CD Pipeline**: GitHub Actions template for automated linting (`tsc --noEmit`), testing (`vitest run`), and Docker/Vite builds.
- **Licensing**: Open-source license attribution for all integrated academic and public datasets (CC0, CC BY, Public Domain).
