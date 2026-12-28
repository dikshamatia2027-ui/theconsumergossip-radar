import Parser from 'rss-parser';
import * as cheerio from 'cheerio';
import nodemailer from 'nodemailer';

const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';
// Free-tier Gemini models, tried in order. Override with the GEMINI_MODEL secret/env if needed.
const GEMINI_MODELS = [
  ...(process.env.GEMINI_MODEL ? [process.env.GEMINI_MODEL] : []),
  'gemini-3-flash-preview',
  'gemini-2.5-flash-lite',
  'gemini-flash-latest',
  'gemini-flash-lite-latest'
];
const EM = String.fromCharCode(8212);

const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
const GMAIL_USER = process.env.GMAIL_USER || 'diksha.matia2027@mastersunion.org';
const GMAIL_APP_PASSWORD = process.env.GMAIL_APP_PASSWORD;
const RECIPIENT_EMAIL = process.env.RECIPIENT_EMAIL || GMAIL_USER;

if (!GEMINI_API_KEY) throw new Error('Missing GEMINI_API_KEY environment variable (free key from aistudio.google.com).');
if (!GMAIL_APP_PASSWORD) throw new Error('Missing GMAIL_APP_PASSWORD environment variable.');

// 1. Content & radar configuration
function buildConfig() {
  const rawTopic = String(process.env.TOPIC || '').trim();
  const isManual = rawTopic.length >= 3;
  const topic = isManual
    ? rawTopic
    : 'Global and Indian brand marketing campaigns, rebrands, consumer psychology, D2C strategy, and viral brand moments';
  const extraContext =
    String(process.env.EXTRA_CONTEXT || '').trim().slice(0, 1200) ||
    'Curate the sharpest real-time marketing, brand strategy, and consumer behavior stories globally and in India for @theconsumergossip Reels.';

  const feeds = [
    // Free global marketing, retail & advertising publications (no paywalls)
    'https://www.marketingdive.com/feeds/news/',
    'https://www.retaildive.com/feeds/news/',
    'https://www.socialmediatoday.com/feeds/news/',
    'https://www.thedrum.com/feeds/news',
    'https://www.adexchanger.com/feed/',
    // Free Indian advertising, brand campaigns & D2C marketing
    'https://www.afaqs.com/rss/news',
    'https://www.socialsamosa.com/feed/',
    'https://www.exchange4media.com/rss-feed/advertising-news.xml'
  ];

  if (isManual) {
    feeds.push(
      `https://news.google.com/rss/search?q=${encodeURIComponent(topic + ' (marketing OR campaign OR brand OR advertising) when:7d')}&hl=en-IN&gl=IN&ceid=IN:en`
    );
  } else {
    feeds.push(
      `https://news.google.com/rss/search?q=${encodeURIComponent('("brand campaign" OR "rebrand" OR "marketing campaign" OR "ad campaign" OR "packaging redesign" OR "brand collab") when:3d')}&hl=en-US&gl=US&ceid=US:en`
    );
    feeds.push(
      `https://news.google.com/rss/search?q=${encodeURIComponent('("brand campaign" OR "marketing campaign" OR "ad campaign" OR "D2C brand" OR "rebrand") India when:3d')}&hl=en-IN&gl=IN&ceid=IN:en`
    );
  }

  const stop = new Set([
    'how','why','what','are','was','were','the','and','for','with','from','into','its','new','use','using',
    'can','you','your','our','their','about','global','indian','india','brand','brands','marketing','campaigns','consumer','moments'
  ]);
  const topicTerms = isManual
    ? [...new Set((topic.toLowerCase().match(/[a-z0-9][a-z0-9-]{1,}/g) || []).filter((t) => !stop.has(t)))]
    : ['campaign','rebrand','ad','commercial','packaging','billboard','guerrilla','collab','influencer','d2c','pricing','loyalty','stunt','slogan','logo','popup','pop-up'];

  return {
    mode: isManual ? 'focused_topic' : 'scheduled_radar',
    brandHandle: '@theconsumergossip',
    topic,
    extraContext,
    topicTerms,
    lookbackDays: isManual ? 7 : 3,
    feeds,
    maxArticles: 12,
    styleGuide:
      'Voice of @theconsumergossip (Brands | Marketing | Gossips): sharp, conversational English with occasional natural Hinglish; punchy 3-second visual hook, dry wit, playful skepticism, and clear business/consumer-psychology contrast (e.g. hype vs execution, aesthetic minimalism vs buyer recognition). Zero em dashes. Never invent facts, numbers, or first-person experiences. Always attribute sources cleanly.'
  };
}

const WRITING_SAMPLES = [
  {
    title: 'The Consumer Gossip — Instagram Reels Voice & Structure',
    usage: 'STYLE ONLY: match this pacing, hook contrast, and source-citing format',
    text: 'Bio: Brands | Marketing | Gossips. Recent Reel patterns: (1) Hook: "FRED AGAIN X MARKETING" — Fred again.. sold out his India presale in 15 minutes with local newspaper front pages, Painter Kafeel street art, and a cricket jersey, then Gurugram gate friction reminded everyone that hype gets fans to the venue, while execution shapes what they remember. (2) Hook: Duolingo Visa Paath — Praying for your visa is already a full-time job, so Duolingo handed out prayer booklets outside visa temples to help you practice the language before you even pack your bags. Smartest temple run of the season. (3) Hook: "WHY JAGUAR" — Jaguar dropped a car ad with zero cars and became a fashion meme for 48 hours straight. Shock value gets the internet talking, sure, but pink suits do not sell luxury EVs once your legacy buyers walk out the door. Bold reset or brand suicide? Always ends with a debate question for comments and lists Sources.'
  },
  {
    title: 'Doomscrolling Trap of Dating Apps (Medium Reference)',
    usage: 'STYLE ONLY: behavioral science and business-incentive framing',
    text: 'Move from relatable consumer observation to the business incentives and psychological mechanisms behind it (e.g. variable rewards, decision fatigue, paradox of choice). End with a sharp question or punchline.'
  }
];

// 2. RSS discovery & ranking
function norm(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function matches(term, hay) {
  const t = norm(term);
  if (!t) return false;
  if (t.includes(' ')) return (' ' + hay + ' ').includes(' ' + t + ' ');
  return hay.split(' ').some((w) => w === t || (t.length >= 5 && w.startsWith(t)));
}

async function fetchAndRankFeeds(cfg) {
  const parser = new Parser({ timeout: 15000 });
  const marketingTerms = [
    'brand','marketing','campaign','advertis','commercial','rebrand','packaging','logo','slogan',
    'billboard','guerrilla','collab','collaborat','influencer','creator','viral','stunt','meme',
    'd2c','consumer','cmo','ad spend','brand strategy','positioning','pricing','loyalty','popup',
    'pop-up','presale','omnichannel','super bowl','experiential','sponsorship','endorsement','ambassador'
  ];
  const offTopicTerms = [
    'stock market','sensex','nifty','rbi','federal reserve','gdp','tariff','semiconductor',
    'data center','chipmaker','quarterly earnings','shareholder','antitrust lawsuit','parliament','election'
  ];
  const paywalledDomains = [
    'adweek.com','adage.com','marketingweek.com','campaignlive.co.uk','campaignlive.com',
    'wsj.com','ft.com','bloomberg.com','businessinsider.com','theinformation.com','economist.com'
  ];
  const stop = new Set(['how','why','what','are','was','were','the','and','for','with','from','into','its','new','use','using','can','you','your','our','their','about','in','on','of','to','a','an']);
  const topicTerms = cfg.topicTerms.filter((t) => !stop.has(t));

  const feedResults = await Promise.allSettled(cfg.feeds.map((url) => parser.parseURL(url)));
  const seen = new Set();
  const results = [];

  for (const res of feedResults) {
    if (res.status !== 'fulfilled' || !res.value?.items) continue;
    for (const r of res.value.items) {
      if (!r.title || !/^https:\/\//i.test(r.link || '')) continue;
      if (paywalledDomains.some((d) => r.link.toLowerCase().includes(d))) continue;
      const date = Date.parse(r.isoDate || r.pubDate || '');
      if (!Number.isFinite(date) || Date.now() - date > cfg.lookbackDays * 86400000 || date > Date.now() + 86400000) {
        continue;
      }
      const key = norm(r.title);
      if (seen.has(key)) continue;
      seen.add(key);

      const contentText = String(r.content || '').replace(/<[^>]*>/g, ' ').slice(0, 1200);
      const snippetText = String(r.contentSnippet || '').slice(0, 1200);
      const titleHay = norm(r.title);
      const snippetHay = norm(snippetText);
      const hay = norm(`${r.title} ${snippetText} ${contentText}`);

      if (offTopicTerms.some((t) => matches(t, titleHay))) continue;

      const titleMatches = topicTerms.filter((t) => matches(t, titleHay));
      const topicMatches = [...new Set([...titleMatches, ...topicTerms.filter((t) => matches(t, snippetHay))])];
      const matchedTitle = marketingTerms.filter((t) => matches(t, titleHay));
      const matched = marketingTerms.filter((t) => matches(t, hay));
      const discoveryOnly = /news\.google\.com/.test(r.link);

      if (cfg.mode === 'scheduled_radar') {
        if (matchedTitle.length < 1 && matched.length < 2) continue;
      } else {
        if (discoveryOnly ? (!titleMatches.length && matchedTitle.length < 1) : (!titleMatches.length && matchedTitle.length < 1 && topicMatches.length < 2)) {
          continue;
        }
      }

      const bonus =
        (matches('campaign', titleHay) ? 6 : 0) +
        (matches('rebrand', titleHay) ? 8 : 0) +
        (matches('ad', titleHay) || matches('commercial', titleHay) ? 5 : 0) +
        (matches('packaging', titleHay) || matches('collab', titleHay) || matches('stunt', titleHay) ? 6 : 0);

      results.push({
        title: r.title,
        url: r.link,
        publishedDate: new Date(date).toISOString(),
        excerpt: String(r.contentSnippet || r.content || '').replace(/<[^>]*>/g, ' ').slice(0, 1800),
        matchedTerms: [...new Set([...topicMatches, ...matched])],
        topicMatches,
        score: titleMatches.length * 15 + topicMatches.length * 3 + matchedTitle.length * 6 + matched.length * 2 + bonus,
        discoveryOnly
      });
    }
  }

  results.sort((a, b) => b.score - a.score || Date.parse(b.publishedDate) - Date.parse(a.publishedDate));
  if (!results.length) {
    throw new Error('No recent relevant marketing or consumer stories found in the lookback window.');
  }

  const direct = results.filter((x) => !x.discoveryOnly).slice(0, Math.ceil(cfg.maxArticles * 0.75));
  const discovery = results.filter((x) => x.discoveryOnly).slice(0, cfg.maxArticles - direct.length);
  return [...direct, ...discovery];
}

// 3. Full article scraping (parallel, fast timeout)
async function enrichSources(ranked) {
  const sources = await Promise.all(
    ranked.map(async (original, i) => {
      let articleText = '';
      let ogImage = '';
      let imageCredit = '';
      let outboundLinks = [];

      if (!original.discoveryOnly) {
        try {
          const res = await fetch(original.url, {
            headers: { 'User-Agent': 'Mozilla/5.0 (compatible; ConsumerGossipRadar/1.0)' },
            signal: AbortSignal.timeout(10000)
          });
          if (res.ok) {
            const html = await res.text();
            const $ = cheerio.load(html);
            $('script,style,nav,footer,header,form,aside').remove();
            articleText = $('article').text().replace(/\s+/g, ' ').trim();
            if (articleText.length < 300) {
              articleText = $('main').text().replace(/\s+/g, ' ').trim();
            }
            if (articleText.length < 300) {
              articleText = $('p')
                .map((_, el) => $(el).text().trim())
                .get()
                .filter((t) => t.length > 40)
                .join(' ')
                .replace(/\s+/g, ' ')
                .trim();
            }
            ogImage = $('meta[property="og:image"]').attr('content') || '';
            imageCredit = $('figcaption').first().text().trim();
            outboundLinks = $('article a[href], main a[href]')
              .map((_, el) => $(el).attr('href'))
              .get()
              .filter((u) => /^https:\/\//.test(u))
              .slice(0, 12);
          }
        } catch {
          // Individual page fetch failures fall back to RSS excerpt
        }
      }

      const rss = String(original.excerpt || '').replace(/\s+/g, ' ').trim();
      const pageOk = !original.discoveryOnly && articleText.length >= 400;
      const rssOk = !original.discoveryOnly && rss.length >= 400;
      const rssLimited = !original.discoveryOnly && rss.length >= 40;
      const evidence = pageOk ? articleText : rssOk ? rss : rssLimited ? rss : original.title;

      return {
        id: 'S' + (i + 1),
        ...original,
        articleText: evidence.slice(0, 10000),
        accessStatus: pageOk
          ? 'publisher page text retrieved'
          : rssOk
          ? 'substantial publisher RSS text used'
          : rssLimited
          ? 'limited publisher RSS excerpt; claims must stay narrow'
          : 'insufficient text or discovery-only result',
        image: {
          url: pageOk && /^https:\/\//.test(ogImage) ? ogImage : '',
          sourcePage: original.url,
          credit: imageCredit || 'Publisher page; image reuse rights unverified'
        },
        sourceLinks: outboundLinks,
        verificationStatus:
          pageOk || rssOk
            ? 'source text retrieved; claims still require audit'
            : 'discovery/metadata only; cannot support factual claims'
      };
    })
  );

  const stop = new Set('the and for with this that from your their into how why what are was has have its new more says after over about will'.split(' '));
  const counts = {};
  for (const s of sources) {
    const words = (s.title + ' ' + s.excerpt).toLowerCase().match(/[a-z][a-z-]{2,}/g) || [];
    for (let i = 0; i < words.length - 1; i++) {
      if (stop.has(words[i]) || stop.has(words[i + 1])) continue;
      const p = words[i] + ' ' + words[i + 1];
      counts[p] = (counts[p] || 0) + 1;
    }
  }
  const keywordCandidates = Object.entries(counts)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 12)
    .map(([phrase, count]) => ({ phrase, occurrences: count }));

  return { sources, keywordCandidates };
}

// 4. Wikimedia Commons openly licensed image search & download
async function findCommonsImage(cfg, keywordCandidates, primarySubject = '') {
  const queries = [
    primarySubject,
    cfg.mode === 'focused_topic' ? cfg.topic : '',
    keywordCandidates[0]?.phrase,
    'marketing campaign'
  ].filter(Boolean);

  for (const query of queries) {
    const url =
      'https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrsearch=' +
      encodeURIComponent(query) +
      '&gsrnamespace=6&gsrlimit=20&prop=imageinfo&iiprop=url%7Cextmetadata%7Cmime%7Cthumbmime&iiurlwidth=1200&format=json';

    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': 'ConsumerGossipRadar/1.0 (https://github.com/dikshamatia2027-ui/theconsumergossip-radar)' },
        signal: AbortSignal.timeout(15000)
      });
      if (!res.ok) continue;
      const data = await res.json();
      const pages = Object.values(data.query?.pages || {});
      for (const p of pages) {
        const info = p.imageinfo?.[0] || {};
        const m = info.extmetadata || {};
        const license = String(m.LicenseShortName?.value || '');
        const mime = String(info.mime || info.thumbmime || '');
        const raster = /^image\//i.test(mime) && !/svg/i.test(mime);
        const ok =
          raster &&
          /^(CC BY|CC BY-SA|CC0|Public domain)/i.test(license) &&
          /^https:\/\//i.test(info.thumburl || info.url || '') &&
          /^https:\/\//i.test(info.descriptionurl || '');
        if (ok) {
          const imgUrl = info.thumburl || info.url;
          const imgRes = await fetch(imgUrl, {
            headers: { 'User-Agent': 'ConsumerGossipRadar/1.0 (https://github.com/dikshamatia2027-ui/theconsumergossip-radar)' },
            signal: AbortSignal.timeout(15000)
          });
          if (!imgRes.ok) continue;
          const buffer = Buffer.from(await imgRes.arrayBuffer());
          const ext = mime.includes('png') ? 'png' : 'jpg';
          return {
            name: String(p.title || '').replace(/^File:/, ''),
            url: imgUrl,
            descriptionUrl: info.descriptionurl,
            license,
            artist: String(m.Artist?.value || 'creator not listed').replace(/<[^>]*>/g, ' ').trim(),
            filename: `commons-image.${ext}`,
            buffer
          };
        }
      }
    } catch {
      continue;
    }
  }
  return null;
}

// 5. Gemini API helpers (free tier via Google AI Studio)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function geminiRequest(body, { models = GEMINI_MODELS, maxAttempts = 2, timeoutMs = 60000 } = {}) {
  let lastErr;
  for (const model of models) {
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      let res;
      try {
        res = await fetch(`${GEMINI_API_BASE}/${model}:generateContent`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': GEMINI_API_KEY },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(timeoutMs)
        });
      } catch (err) {
        lastErr = err;
        console.log(`  Attempt ${attempt}/${maxAttempts} network/timeout error on ${model}: ${err.message}`);
        if (attempt < maxAttempts) await sleep(5000);
        continue;
      }
      if (res.ok) {
        const json = await res.json();
        const parts = json.candidates?.[0]?.content?.parts || [];
        const text = parts.map((p) => p.text || '').join('');
        if (text) return { text, json, model };
        lastErr = new Error(`Gemini (${model}) returned no text. Finish reason: ${json.candidates?.[0]?.finishReason || 'unknown'}`);
        break;
      }
      const errText = (await res.text()).slice(0, 300);
      lastErr = new Error(`Gemini (${model}) error ${res.status}: ${errText}`);
      console.log(`  Attempt ${attempt}/${maxAttempts} failed on ${model} (${res.status})`);
      if (res.status === 429 || res.status >= 500) {
        if (attempt < maxAttempts) await sleep(attempt * 10000);
        continue;
      }
      if (res.status === 400 && /API key/i.test(errText)) throw lastErr;
      break;
    }
  }
  throw lastErr;
}

function parseJson(raw) {
  const cleaned = String(raw).replace(/^\s*```(?:json)?\s*/i, '').replace(/\s*```\s*$/, '');
  try {
    return JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start >= 0 && end > start) return JSON.parse(cleaned.slice(start, end + 1));
    throw new Error('Gemini returned malformed JSON.');
  }
}

async function callGemini(prompt, { maxTokens = 4000, temperature = 0.2 } = {}) {
  let lastErr;
  for (let tryNum = 1; tryNum <= 2; tryNum++) {
    const { text, model } = await geminiRequest({
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      generationConfig: { temperature, maxOutputTokens: maxTokens, responseMimeType: 'application/json' }
    });
    console.log(`  Gemini model used: ${model}`);
    try {
      return parseJson(text);
    } catch (err) {
      lastErr = err;
      console.log(`  Malformed JSON from ${model} (attempt ${tryNum}/2), retrying...`);
    }
  }
  throw lastErr;
}

// Optional: live Google Search grounding to catch stories the RSS feeds missed.
// If the free tier does not allow it, the pipeline continues with RSS sources only.
async function fetchLiveSearchBriefing(cfg) {
  const prompt =
    cfg.mode === 'focused_topic'
      ? `Search the web for the most important news from the last 7 days about: ${cfg.topic}. Focus on marketing, brand strategy, campaigns, and consumer behavior angles. Summarize the 5 most relevant developments as factual bullet points with dates and the publication that reported each. Do not speculate.`
      : `Search the web for the 6 most talked-about brand marketing stories from the last 3 days, mixing global and India (campaigns, rebrands, viral ads, D2C moves, brand controversies, consumer trends). For each, give a factual 2-3 sentence summary with the date and the publication that reported it. Do not speculate.`;
  try {
    const { text, json } = await geminiRequest(
      {
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        tools: [{ google_search: {} }],
        generationConfig: { temperature: 0.2, maxOutputTokens: 3000 }
      },
      { models: [GEMINI_MODELS[0]], maxAttempts: 1, timeoutMs: 25000 }
    );
    const chunks = json.candidates?.[0]?.groundingMetadata?.groundingChunks || [];
    const links = chunks
      .map((c) => c.web)
      .filter((w) => w && /^https:\/\//.test(w.uri || ''))
      .slice(0, 10);
    if (!links.length || text.length < 300) return null;
    return { text, links };
  } catch (err) {
    console.log(`Live Google Search grounding skipped: ${err.message.slice(0, 160)}`);
    return null;
  }
}

// 6. HTML formatting & Gmail delivery
const clean = (v) =>
  String(v ?? '')
    .split(EM)
    .map((s) => s.trim())
    .filter(Boolean)
    .join(', ')
    .replace(/,{2,}/g, ',')
    .trim();

const esc = (v) =>
  clean(v).replace(/[&<>'"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[c]));

function formatEmailHtml(cfg, packet, audit, data, commonsImage) {
  const sources = new Map(packet.sources.map((s) => [s.id, s]));
  const used = new Set();
  const refs = (ids) =>
    (Array.isArray(ids) ? ids : [])
      .map((id) => {
        const s = sources.get(id);
        if (!s || !/^https:\/\//i.test(s.url)) return '';
        used.add(id);
        return `<a href="${esc(s.url)}">[${esc(id)}]</a>`;
      })
      .filter(Boolean)
      .join(' ');

  const sourceLinksLine = (ids) => {
    const links = (Array.isArray(ids) ? ids : [])
      .map((id) => {
        const s = sources.get(id);
        if (!s || !/^https:\/\//i.test(s.url)) return '';
        used.add(id);
        return `<a href="${esc(s.url)}" style="color:#2563eb;text-decoration:underline">${esc(s.title)}</a>`;
      })
      .filter(Boolean);
    return links.length
      ? `<p style="font:13px/1.5 Arial,sans-serif;margin:8px 0 0;color:#374151"><strong>Read full article:</strong> ${links.join(' · ')}</p>`
      : '';
  };

  const insightsHtml = (data.realTimeInsights || [])
    .map(
      (item, idx) => `
      <div style="padding:14px 16px;margin:0 0 14px;background:#f8f8fa;border-left:4px solid #1f2937;border-radius:4px">
        <div style="font:700 12px Arial,sans-serif;color:#555;text-transform:uppercase;letter-spacing:0.5px">#${idx + 1} · ${esc(item.region || 'Global')} · ${esc(item.category || 'Marketing')}</div>
        <h3 style="font:700 18px/1.35 Arial,sans-serif;margin:6px 0">${esc(item.headline)} ${refs(item.sourceIds)}</h3>
        <p style="font:15px/1.6 Georgia,serif;margin:0 0 8px"><strong>What happened:</strong> ${esc(item.whatHappened)}</p>
        <p style="font:15px/1.6 Georgia,serif;margin:0"><strong>Consumer psychology / Brand angle:</strong> ${esc(item.consumerPsychology)}</p>
        ${sourceLinksLine(item.sourceIds)}
      </div>`
    )
    .join('');

  const scriptsHtml = (data.reelScripts || [])
    .map((s, idx) => {
      const cues = (Array.isArray(s.visualCues) ? s.visualCues : []).map((c) => `<li>${esc(c)}</li>`).join('');
      const tags = (Array.isArray(s.hashtags) ? s.hashtags : []).map((t) => esc(t)).join(' ');
      return `
      <div style="padding:18px;margin:0 0 22px;border:1px solid #e5e7eb;border-radius:8px">
        <div style="font:700 12px Arial,sans-serif;color:#7c3aed;text-transform:uppercase">Reel Script ${idx + 1} · ${esc(s.format || 'Talking Head + B-Roll')}</div>
        <h3 style="font:700 20px/1.3 Arial,sans-serif;margin:6px 0 10px">${esc(s.title)} ${refs(s.sourceIds)}</h3>
        <p style="font:14px/1.5 Arial,sans-serif;background:#fef3c7;padding:8px 12px;border-radius:4px;margin:0 0 12px"><strong>On-Screen Hook Text:</strong> ${esc(s.onScreenHook)}</p>
        <p style="font:16px/1.65 Georgia,serif;margin:0 0 10px"><strong>0-3s Spoken Hook:</strong> ${esc(s.hookLine)}</p>
        <p style="font:16px/1.7 Georgia,serif;margin:0 0 12px;white-space:pre-line"><strong>Script:</strong>\n${esc(s.bodyScript)}</p>
        ${cues ? `<div style="font:14px/1.5 Arial,sans-serif;margin:0 0 10px"><strong>Visual / B-Roll Cues:</strong><ul style="margin:4px 0 0 18px">${cues}</ul></div>` : ''}
        <p style="font:14px/1.55 Arial,sans-serif;margin:0 0 8px"><strong>Caption:</strong> ${esc(s.caption)}<br><strong>Comment CTA:</strong> ${esc(s.ctaQuestion)}</p>
        <p style="font:13px/1.5 Arial,sans-serif;color:#555;margin:0">${tags}</p>
        ${sourceLinksLine(s.sourceIds)}
      </div>`;
    })
    .join('');

  const mediumHtml =
    data.mediumAngle && data.mediumAngle.title
      ? `<h2>Optional Medium Essay Angle (1,200 words)</h2>
         <p style="font:15px/1.6 Georgia,serif"><strong>${esc(data.mediumAngle.title)}</strong> ${refs(data.mediumAngle.sourceIds)}<br>${esc(data.mediumAngle.hook)}<br><em>Why it fits Medium:</em> ${esc(data.mediumAngle.whyItWorksForMedium)}</p>${sourceLinksLine(data.mediumAngle.sourceIds)}`
      : '';

  const imgHtml = commonsImage
    ? `<figure style="margin:20px 0"><a href="${esc(commonsImage.descriptionUrl)}"><img src="${esc(commonsImage.url)}" alt="${esc(commonsImage.name)}" style="width:100%;max-height:360px;object-fit:cover;border-radius:8px"></a><figcaption style="font:12px Arial,sans-serif;color:#666;margin-top:6px">Attached image: ${esc(commonsImage.name)} · ${esc(commonsImage.artist)} · ${esc(commonsImage.license)}</figcaption></figure>`
    : '';

  const listedIds = used.size ? [...used] : packet.sources.map((s) => s.id);
  const sourceList = listedIds
    .map((id) => {
      const s = sources.get(id);
      if (!s || !/^https:\/\//i.test(s.url)) return '';
      return `<li>[${esc(id)}] <a href="${esc(s.url)}">${esc(s.title)}</a> (${esc(s.publishedDate)})<br><small>${esc(s.accessStatus)}</small></li>`;
    })
    .filter(Boolean)
    .join('');

  const auditWarnings = (audit.editorWarnings || [])
    .concat((audit.researchGaps || []).map((x) => 'Research gap: ' + x))
    .map((n) => `<li>${esc(n)}</li>`)
    .join('');
  const notes = (data.editorNotes || []).map((n) => `<li>${esc(n)}</li>`).join('');

  const limited = data.status !== 'ready' || (data.reasons || []).length > 0;
  const warning = limited
    ? `<p style="padding:12px;background:#fff5da;border-left:4px solid #d9a441;font:14px/1.5 Arial,sans-serif"><strong>PRELIMINARY — fact-check before recording.</strong> ${esc((data.reasons || []).join(' '))}</p>`
    : `<p style="font:13px Arial,sans-serif;color:#666">Curated for ${esc(cfg.brandHandle)} · Mode: ${esc(cfg.mode)}</p>`;

  const editionTitle = clean(data.editionTitle) || 'The Consumer Gossip — Real-Time Marketing Radar';
  const html = `<html><body style="padding:24px;max-width:760px;margin:auto;color:#1f2937">${warning}<h1 style="font:700 30px/1.2 Arial,sans-serif;margin:8px 0">${esc(editionTitle)}</h1><p style="font:16px/1.55 Georgia,serif;color:#4b5563;margin:0 0 24px">${esc(data.editionSummary || '')}</p>${imgHtml}<h2>Real-Time Marketing & Consumer Insights</h2>${insightsHtml}<h2>Ready-to-Shoot Reel Scripts (@theconsumergossip)</h2>${scriptsHtml}${mediumHtml}<hr><h2>Sources Used</h2><ol style="font:14px/1.6 Arial,sans-serif">${sourceList || '<li>No accessible source text was cited.</li>'}</ol>${auditWarnings ? '<h2>Research Gaps & Warnings</h2><ul>' + auditWarnings + '</ul>' : ''}${notes ? '<h2>Editor Notes</h2><ul>' + notes + '</ul>' : ''}</body></html>`;

  return {
    subject: `${limited ? '[Fact-Check] ' : ''}The Consumer Gossip Radar: ${editionTitle.replace(/[\r\n]+/g, ' ').slice(0, 110)}`,
    html
  };
}

// Main execution
async function main() {
  const cfg = buildConfig();
  console.log(`Starting Consumer Gossip Radar in mode: ${cfg.mode}`);

  const ranked = await fetchAndRankFeeds(cfg);
  console.log(`Ranked ${ranked.length} recent stories.`);

  const packet = await enrichSources(ranked);

  const live = await fetchLiveSearchBriefing(cfg);
  if (live) {
    const id = 'S' + (packet.sources.length + 1);
    packet.sources.push({
      id,
      title: 'Live Google Search briefing (' + live.links.map((l) => l.title).filter(Boolean).slice(0, 4).join(', ') + ')',
      url: live.links[0].uri,
      publishedDate: new Date().toISOString(),
      excerpt: live.text.slice(0, 1800),
      articleText: (live.text + '\n\nGrounding links: ' + live.links.map((l) => `${l.title}: ${l.uri}`).join(' | ')).slice(0, 10000),
      accessStatus: 'Google Search grounded summary; verify specifics in the linked reports before recording',
      discoveryOnly: false,
      verificationStatus: 'search-grounded summary; claims still require audit'
    });
    console.log(`Added live Google Search briefing as ${id} (${live.links.length} grounding links).`);
  }

  // Stage 1: Source Audit
  const auditPrompt =
    'Act as a cautious research editor for @theconsumergossip (a sharp global + India marketing, brand strategy, and consumer psychology content channel). Audit only the supplied material. Do not use outside knowledge or pretend you browsed. A Google News/discovery result is a lead only, never evidence. Label corroboration only when two independent supplied sources support the same claim. Do not invent facts, statistics, quotes, or URLs. Return valid JSON only: {overallStatus:"sufficient|limited|insufficient",sourceAssessments:[{sourceId,sourceRole,accessQuality,useRecommendation,claimsSupported:[],claimsNotSupported:[],factsToCrossCheck:[],notes:[]}],crossSourceChecks:[{claim,sourceIds:[],agreement:"corroborated|single_source|conflict|unsupported",editorAction}],researchGaps:[],safeAngle:"",editorWarnings:[]}. Mode: ' +
    cfg.mode +
    '. Focus: ' +
    cfg.extraContext +
    '. SOURCES: ' +
    JSON.stringify(
      packet.sources.map((s) => ({
        id: s.id,
        title: s.title,
        url: s.url,
        publishedDate: s.publishedDate,
        excerpt: s.excerpt.slice(0, 1000),
        articleText: s.articleText.slice(0, 4500),
        accessStatus: s.accessStatus,
        discoveryOnly: s.discoveryOnly
      }))
    );

  const audit = await callGemini(auditPrompt, { maxTokens: 6000, temperature: 0.1 });
  const validAllIds = new Set(packet.sources.map((s) => s.id));
  audit.sourceAssessments = (audit.sourceAssessments || []).filter((s) => validAllIds.has(s.sourceId));

  // Stage 2: Editorial & Reel Plan
  const planPrompt =
    'You are the content strategist for @theconsumergossip (Brands | Marketing | Gossips). STRICT MARKETING FILTER: Reject generic AI infrastructure, macro-economy, stock market, or B2B ad-tech plumbing news. ONLY pick stories about specific consumer-facing BRANDS, ad campaigns, rebrands, packaging/product positioning, guerrilla/event marketing, influencer/creator plays, pricing psychology, or D2C retail strategy (like Duolingo Visa Paath, Jaguar rebrand, Tropicana packaging, Fred again.. presale, or Comet/Theater D2C retail). Build an editorial & Reel-hook plan from the supplied sources and source audit only. Never invent facts or numbers. Identify: (1) 4-5 sharpest real-time brand marketing & consumer psychology insights (mix of global and India where available), and (2) the 2-3 strongest brand stories to turn into short-form Instagram Reel scripts (45-75s) with high-contrast hooks. Also suggest 1 optional Medium deep-dive essay angle if a story has strong behavioral-science depth, and provide imageSearchQuery (2-4 clean words naming the main brand or marketing concept for a Wikimedia Commons photo search). Return valid JSON only: {editionTheme:"",imageSearchQuery:"",topInsights:[{headline:"",region:"Global|India",category:"",whyItMatters:"",consumerLens:"",sourceIds:[]}],reelPlans:[{workingTitle:"",format:"Talking Head + B-Roll|Visual Breakdown|Carousel",onScreenHook:"",centralContrast:"",targetDurationSec:60,sourceIds:[]}],mediumEssayAngle:{title:"",thesis:"",sourceIds:[]},researchGaps:[]}. SOURCE PACKET: ' +
    JSON.stringify(
      packet.sources.map((s) => ({
        id: s.id,
        title: s.title,
        url: s.url,
        date: s.publishedDate,
        excerpt: s.excerpt.slice(0, 500),
        text: s.articleText.slice(0, 2200),
        accessStatus: s.accessStatus,
        discoveryOnly: s.discoveryOnly
      }))
    ) +
    '. SOURCE AUDIT: ' +
    JSON.stringify(audit);

  const plan = await callGemini(planPrompt, { maxTokens: 5000, temperature: 0.3 });

  const commonsImage = await findCommonsImage(cfg, packet.keywordCandidates, plan.imageSearchQuery || '');
  console.log(commonsImage ? `Found Commons image: ${commonsImage.name}` : 'No matching Commons image found.');

  // Stage 3: Insights & Reel Scripts
  const scriptPrompt = [
    `Write a real-time marketing & consumer-insights briefing plus ready-to-record Instagram Reel scripts for Diksha's page @theconsumergossip.`,
    `Mode: ${cfg.mode}. Focus: ${cfg.extraContext}`,
    `VOICE & STYLE: Match @theconsumergossip and the supplied samples. Sharp, conversational English with occasional natural Hinglish, dry sarcasm, zero generic AI fluff, and ZERO em dashes (never use the U+2014 character anywhere).`,
    `FACT RULES: Use supplied publisher text only. Discovery-only results are leads, never evidence. Never invent facts, numbers, quotes, dates, or URLs. Cite sourceIds only when the supplied text supports the specific claim.`,
    `DELIVERABLES:`,
    `1) realTimeInsights: 4-5 crisp, scannable real-time insights from the supplied sources (what happened, the brand/marketing incentive, and the consumer-psychology takeaway).`,
    `2) reelScripts: 2-3 complete, record-ready Instagram Reel scripts (45-70 seconds each, ~120-180 spoken words per script). Each script MUST include: onScreenHook (2-5 punchy words), hookLine (first 3 seconds spoken), bodyScript (spoken script broken into natural beats), visualCues (B-roll / ad clips / screenshots), ctaQuestion (comment-driving question), caption (2-3 punchy lines matching @theconsumergossip), hashtags (5-6 relevant tags including #TheConsumerGossip), and sourceIds.`,
    `3) mediumAngle: 1 optional 1,200-word Medium essay pitch if any story warrants a deeper behavioral-science breakdown.`,
    `Return valid JSON only, no markdown fences: {"status":"ready"|"preliminary","reasons":[],"editionTitle":"","editionSummary":"","realTimeInsights":[{"headline":"","region":"","category":"","whatHappened":"","consumerPsychology":"","sourceIds":[]}],"reelScripts":[{"title":"","format":"","onScreenHook":"","hookLine":"","bodyScript":"","visualCues":[],"ctaQuestion":"","caption":"","hashtags":[],"sourceIds":[]}],"mediumAngle":{"title":"","hook":"","whyItWorksForMedium":"","sourceIds":[]},"evidence":[{"claim":"","assessment":"","sourceIds":[]}],"editorNotes":[]}.`,
    `STYLE SAMPLES: ${JSON.stringify(WRITING_SAMPLES)}`,
    `EDITORIAL PLAN: ${JSON.stringify(plan)}`,
    `SOURCE AUDIT: ${JSON.stringify(audit)}`,
    `SOURCES: ${JSON.stringify(
      packet.sources.slice(0, 13).map((s) => ({
        id: s.id,
        title: s.title,
        url: s.url,
        date: s.publishedDate,
        excerpt: s.excerpt.slice(0, 800),
        text: s.articleText.slice(0, 4000),
        accessStatus: s.accessStatus,
        discoveryOnly: s.discoveryOnly
      }))
    )}`
  ].join('\n');

  const data = await callGemini(scriptPrompt, { maxTokens: 12000, temperature: 0.7 });

  // Quality & citation gate — allow any valid ranked source ID with a real HTTPS URL
  const validSourceIds = new Set(
    packet.sources.filter((s) => /^https:\/\//i.test(s.url || '')).map((s) => s.id)
  );
  const validEvidenceIds = new Set(
    packet.sources.filter((s) => s.articleText && !s.discoveryOnly).map((s) => s.id)
  );
  let invalidRefs = 0;
  const filterIds = (arr) =>
    (Array.isArray(arr) ? arr : []).filter((id) => {
      const ok = validSourceIds.has(id);
      if (!ok) invalidRefs++;
      return ok;
    });

  data.realTimeInsights = (data.realTimeInsights || []).map((x) => ({ ...x, sourceIds: filterIds(x.sourceIds) }));
  data.reelScripts = (data.reelScripts || []).map((x) => ({ ...x, sourceIds: filterIds(x.sourceIds) }));
  if (data.mediumAngle) data.mediumAngle.sourceIds = filterIds(data.mediumAngle.sourceIds);
  data.reasons = Array.isArray(data.reasons) ? data.reasons : [];
  data.editorNotes = Array.isArray(data.editorNotes) ? data.editorNotes : [];

  const supportedRefs =
    data.realTimeInsights.reduce((n, x) => n + x.sourceIds.length, 0) +
    data.reelScripts.reduce((n, x) => n + x.sourceIds.length, 0);

  if (validEvidenceIds.size < 2) {
    data.status = 'preliminary';
    data.reasons.push('Fewer than two accessible non-discovery sources were retrieved.');
  }
  if (!supportedRefs) {
    data.status = 'preliminary';
    data.reasons.push('No insight or script citations map to accessible source IDs.');
  }
  if (invalidRefs) {
    data.status = 'preliminary';
    data.reasons.push(`${invalidRefs} invalid or discovery-only source references were removed.`);
  }
  data.editorNotes.push(
    `Automated quality gate: ${data.realTimeInsights.length} insights, ${data.reelScripts.length} Reel scripts, ${supportedRefs} verified source references.`
  );

  // Send email via Gmail SMTP
  const { subject, html } = formatEmailHtml(cfg, packet, audit, data, commonsImage);
  const transporter = nodemailer.createTransport({
    service: 'gmail',
    auth: {
      user: GMAIL_USER,
      pass: GMAIL_APP_PASSWORD
    }
  });

  await transporter.sendMail({
    from: `"The Consumer Gossip Radar" <${GMAIL_USER}>`,
    to: RECIPIENT_EMAIL,
    subject,
    html,
    attachments: commonsImage
      ? [{ filename: commonsImage.filename, content: commonsImage.buffer }]
      : []
  });

  console.log(`Email sent to ${RECIPIENT_EMAIL}: ${subject}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
