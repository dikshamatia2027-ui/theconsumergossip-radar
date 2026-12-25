# The Consumer Gossip Radar

An automated **3x/week market intelligence & short-form script pipeline** built for [**@theconsumergossip**](https://www.instagram.com/theconsumergossip) (*Brands | Marketing | Gossips*).

Every **Monday, Wednesday, and Friday at 8:00 AM IST** (or on-demand with any custom topic), this pipeline scans global and Indian marketing/business feeds, extracts full article text, fetches openly licensed Wikimedia Commons imagery, runs a **3-stage LLM editorial & fact-checking pipeline**, and delivers ready-to-record Instagram Reel scripts + consumer-psychology insights straight to Gmail.

## Architecture

```mermaid
flowchart LR
    A["Schedule (Mon/Wed/Fri 8 AM IST)<br/>or On-Demand Topic Input"] --> B["RSS & Google News Discovery<br/>(Global + India Feeds)"]
    B --> C["Full-Text HTML Extraction<br/>& Deduplication"]
    B --> L["Gemini + Google Search<br/>Live Briefing"]
    L --> E
    C --> D["Wikimedia Commons<br/>Open-License Image Search"]
    C --> E["Stage 1: LLM Source Audit<br/>(Evidence vs Discovery-Only)"]
    E --> F["Stage 2: Editorial & Hook<br/>Contrast Strategy"]
    F --> G["Stage 3: Reel Scripts +<br/>Consumer Insights"]
    G --> H["Citation & Zero-Em-Dash<br/>Quality Gate"]
    D --> I["Gmail HTML Briefing<br/>+ Image Attachment"]
    H --> I
```

## Key Features
- **Automated 3x/Week Global + India Radar:** Monitors free-to-read marketing & adland publications (Marketing Dive, Retail Dive, Social Media Today, The Drum, AdExchanger, afaqs!, Social Samosa, exchange4media) and targeted Google News RSS feeds, automatically filtering out paywalled domains.
- **On-Demand Deep Dive (`workflow_dispatch`):** Trigger a custom run anytime from GitHub Actions with a specific brand, campaign, or topic.
- **Live Google Search Grounding (Gemini):** Adds a search-grounded briefing to catch stories the RSS feeds missed (falls back to RSS-only if unavailable).
- **3-Stage Fact-Checked LLM Pipeline (Google Gemini API, free tier):**
  1. **Source Audit:** Separates full-text evidence from discovery-only leads and flags unsupported claims.
  2. **Editorial & Hook Strategy:** Identifies 4–5 high-signal insights and 2–3 Reel angles built around brand contrast (e.g., *hype vs. execution*, *minimalism vs. buyer recognition*).
  3. **Script Generation:** Outputs record-ready Reel scripts (0–3s hook, 45–70s spoken script, B-roll cues, caption, CTA question, hashtags) plus an optional 1,200-word Medium essay pitch.
- **Open-License Image Attachment:** Automatically searches Wikimedia Commons (`CC BY`, `CC BY-SA`, `CC0`, `Public domain`) and attaches a relevant image to the email.
- **Zero-Em-Dash & Citation Gates:** Programmatically strips invalid/unverified source IDs and removes em dashes (`—`).

## Setup (GitHub Actions)
1. Fork or upload this repository to your GitHub account.
2. Go to **Settings → Secrets and variables → Actions** and add:
   - `GEMINI_API_KEY`: A free API key from [Google AI Studio](https://aistudio.google.com/apikey)
   - `GMAIL_USER`: Your Gmail address (e.g. `diksha.matia2027@mastersunion.org`)
   - `GMAIL_APP_PASSWORD`: A 16-character [Google App Password](https://myaccount.google.com/apppasswords)
3. Go to **Actions → The Consumer Gossip Radar → Run workflow** to test immediately.

> The original n8n workflow export is also included in [`n8n/theconsumergossip-n8n-workflow.json`](n8n/theconsumergossip-n8n-workflow.json).
