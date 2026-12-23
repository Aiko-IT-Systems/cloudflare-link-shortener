import { LinkRecord } from "./types";
import { SiteConfig } from "./config";

type PageMeta = {
	description?: string;
	imageUrl?: string;
	videoUrl?: string;
	videoWidth?: number;
	videoHeight?: number;
	pageUrl?: string;
	siteName?: string;
	suppressSocialPreview?: boolean;
	discordComponentEmbed?: string;
};

function escapeHtml(value: string): string {
	return value
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&#39;");
}

// Social CDN signatures include every query separator. These values are accepted
// only by the social-media metadata extractor, so keep `&` literal for crawlers
// that do not decode HTML entities before requesting the MP4.
function escapeMediaUrl(value: string): string {
	return value
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&#39;");
}

function escapeDiscordMarkdown(value: string): string {
	return value
		.replace(/\\/g, "\\\\")
		.replace(/([*_~`\[\]<>])/g, "\\$1")
		.replace(/@/g, "@\u200b")
		.replace(/\r?\n/g, " ");
}

function scriptSafeJson(value: unknown): string {
	return JSON.stringify(value)
		.replace(/</g, "\\u003c")
		.replace(/>/g, "\\u003e")
		.replace(/&/g, "\\u0026")
		.replace(/\u2028/g, "\\u2028")
		.replace(/\u2029/g, "\\u2029");
}

const AITSYS_GO_REPOSITORY =
	"https://github.com/Aiko-IT-Systems/cloudflare-link-shortener";
// Discord rejects an entire Component Embed when its JSON document exceeds this
// limit. Signed social-CDN URLs can be hundreds of bytes each, so the renderer
// must choose a fitting prefix rather than blindly emitting ten gallery items.
const DISCORD_COMPONENT_EMBED_MAX_BYTES = 3_000;

function discordComponentEmbed(
	config: SiteConfig,
	record: LinkRecord,
	pageUrl: string,
): string {
	if (record.suppressSocialPreview) return "";
	const seen = new Set<string>();
	const gallerySource = record.embedMedia?.length
		? record.embedMedia
		: [
				...(record.embedImageUrl
					? [{ kind: "image" as const, url: record.embedImageUrl }]
					: []),
				...(record.embedVideoUrl
					? [
							{
								kind: "video" as const,
								url: record.embedVideoUrl,
								...(record.embedVideoWidth
									? { width: record.embedVideoWidth }
									: {}),
								...(record.embedVideoHeight
									? { height: record.embedVideoHeight }
									: {}),
							},
						]
					: []),
			];
	const isInstagramReel = (() => {
		try {
			const url = new URL(record.destinationUrl);
			return (
				(url.hostname === "instagram.com" ||
					url.hostname === "www.instagram.com") &&
				url.pathname.startsWith("/reel/")
			);
		} catch {
			return false;
		}
	})();
	const componentMedia =
		isInstagramReel && gallerySource.some((item) => item.kind === "video")
			? gallerySource.filter((item) => item.kind === "video")
			: gallerySource;
	const media = componentMedia
		.filter((item) => {
			if (seen.has(item.url)) return false;
			seen.add(item.url);
			return true;
		})
		.slice(0, 10);
	const title = escapeDiscordMarkdown(
		record.embedTitle ?? record.title ?? record.destinationUrl,
	);
	const description = record.embedDescription?.trim();
	const privacyUrl = new URL("/privacy", pageUrl).toString();
	const extraMediaText = (gallery: typeof media): string | undefined => {
		const omitted = media.slice(gallery.length);
		if (!omitted.length) return undefined;
		const noun = omitted.every((item) => item.kind === "image")
			? "image"
			: "media item";
		return `-# +${omitted.length} more ${noun}${omitted.length === 1 ? "" : "s"} at the destination.`;
	};
	const buildComponent = (gallery: typeof media) => {
		const extra = extraMediaText(gallery);
		return {
			component: {
				type: 17,
				accent_color: Number.parseInt(config.brandColor.slice(1), 16),
				components: [
					{
						type: 9,
						components: [
							{
								type: 10,
								content: `## ${title}`,
							},
						],
						accessory: {
							type: 28,
							groups: [
								{
									components: [
										{
											type: 26,
											style: 3,
											label: "Open",
											description: "Open the original url",
											url: record.destinationUrl,
										},
									],
								},
								{
									label: "About",
									components: [
										{
											type: 26,
											style: 3,
											label: "Privacy",
											description: "Read the privacy policy",
											url: privacyUrl,
										},
										{
											type: 26,
											style: 3,
											label: "Selfhost",
											description: "Made with 💕 by AITSYS",
											url: AITSYS_GO_REPOSITORY,
										},
									],
								},
							],
						},
					},
					...(description
						? [
								{
									type: 24,
									items: [
										{
											label: "Description",
											components: [
												{
													type: 10,
													content: escapeDiscordMarkdown(description),
												},
											],
										},
									],
								},
							]
						: []),
					...(gallery.length
						? [
								{
									type: 12,
									items: gallery.map((item) => ({
										media: { url: item.url },
										...(item.description
											? { description: escapeDiscordMarkdown(item.description) }
											: {}),
									})),
								},
							]
						: []),
					...(extra ? [{ type: 10, content: extra }] : []),
					{
						type: 14,
						spacing: 1,
					},
					{
						type: 10,
						content:
							`-# ${config.siteName} is a privacy-first, self-hostable link shortener.`,
					},
				],
			},
		};
	};
	const encoder = new TextEncoder();
	const fits = (candidate: typeof media) =>
		encoder.encode(scriptSafeJson(buildComponent(candidate))).byteLength <=
		DISCORD_COMPONENT_EMBED_MAX_BYTES;
	const gallery: typeof media = [];
	for (const item of media) {
		if (!fits([...gallery, item])) break;
		gallery.push(item);
	}
	const component = buildComponent(gallery);
	const json = scriptSafeJson(component);
	return encoder.encode(json).byteLength <= DISCORD_COMPONENT_EMBED_MAX_BYTES
		? `<script id="discord:component-embed" type="application/json">${json}</script>`
		: "";
}

function metaTags(
	title: string,
	config: SiteConfig,
	meta: PageMeta = {},
): string {
	if (meta.suppressSocialPreview) {
		return "";
	}

	const description =
		meta.description ??
		`Transparent ${config.siteName} short link preview. No click analytics, cookies, or tracking pixels.`;
	const siteName = meta.siteName ?? config.siteName;
	const tags = [
		["property", "og:type", meta.videoUrl ? "video.other" : "website"],
		["property", "og:title", title],
		["property", "og:description", description],
		["property", "og:site_name", siteName],
		["name", "twitter:card", meta.imageUrl ? "summary_large_image" : "summary"],
		["name", "twitter:title", title],
		["name", "twitter:description", description],
		["name", "theme-color", config.brandColor],
	];

	if (meta.pageUrl) {
		tags.push(["property", "og:url", meta.pageUrl]);
	}

	if (meta.imageUrl) {
		tags.push(["property", "og:image", meta.imageUrl]);
		tags.push(["name", "twitter:image", meta.imageUrl]);
	}

	if (meta.videoUrl) {
		tags.push(["property", "og:video", meta.videoUrl]);
		tags.push(["property", "og:video:secure_url", meta.videoUrl]);
		tags.push(["property", "og:video:type", "video/mp4"]);
		if (meta.videoWidth)
			tags.push(["property", "og:video:width", `${meta.videoWidth}`]);
		if (meta.videoHeight)
			tags.push(["property", "og:video:height", `${meta.videoHeight}`]);
	}

	return tags
		.map(
			([attribute, name, content]) =>
				`<meta ${attribute}="${escapeHtml(name)}" content="${name.startsWith("og:video") ? escapeMediaUrl(content) : escapeHtml(content)}">`,
		)
		.join("\n\t\t");
}

function page(
	config: SiteConfig,
	title: string,
	body: string,
	status = 200,
	meta: PageMeta = {},
): Response {
	return new Response(
		`<!doctype html>
<html lang="en">
	<head>
		<meta charset="utf-8">
		<meta name="viewport" content="width=device-width, initial-scale=1">
		<meta name="robots" content="noindex, nofollow">
		${metaTags(title, config, meta)}
		${meta.discordComponentEmbed ?? ""}
		<title>${escapeHtml(title)} · ${escapeHtml(config.siteName)}</title>
		<link rel="icon" href="${escapeHtml(config.faviconUrl)}">
		<style>
			:root {
				color-scheme: dark;
				font-family: Bahnschrift, "Segoe UI", ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, sans-serif;
				background: #020711;
				color: #f6f8fb;
				--bg: #020711;
				--panel: rgba(39, 39, 39, .82);
				--line: rgba(255, 255, 255, .14);
				--soft-line: rgba(255, 255, 255, .08);
				--text-muted: #c7d4e3;
				--text-dim: #8495a8;
				--cyan: #45c8ff;
				--cyan-soft: rgba(69, 200, 255, .2);
				--go: ${config.brandColor ?? "#fc0fc0"};
				--pink-soft: rgba(252, 15, 192, .2);
				--fg: #f6f8fb;
			}
			* { box-sizing: border-box; }
			body {
				margin: 0;
				min-height: 100vh;
				display: flex;
				align-items: center;
				justify-content: center;
				padding: 2rem 1rem;
				background:
					linear-gradient(115deg, rgba(69, 200, 255, .14), transparent 32rem),
					linear-gradient(245deg, rgba(252, 15, 192, .18), transparent 34rem),
					linear-gradient(145deg, #020711 0%, #272727 52%, #120915 100%);
				overflow-x: hidden;
			}
			main {
				position: relative;
				width: min(72rem, 100%);
				min-height: 34rem;
				padding: 3.25rem;
				border: 1px solid var(--line);
				border-radius: 1.25rem;
				background:
					linear-gradient(90deg, rgba(2, 7, 17, .94), rgba(39, 39, 39, .72) 58%, rgba(18, 9, 21, .74)),
					var(--panel);
				box-shadow: 0 1.5rem 4rem rgba(0, 0, 0, .35);
				overflow: hidden;
			}
			main::before {
				content: "";
				position: absolute;
				inset: 0;
				opacity: .7;
				pointer-events: none;
			}
			main::after {
				content: "";
				position: absolute;
				right: -8rem;
				top: 3rem;
				width: 34rem;
				height: 28rem;
				border: 1px solid rgba(252, 15, 192, .22);
				border-radius: 4rem;
				transform: rotate(-18deg);
				background:
					linear-gradient(135deg, rgba(252, 15, 192, .14), transparent 50%),
					repeating-linear-gradient(90deg, rgba(255, 255, 255, .06) 0 .08rem, transparent .08rem 2rem);
				pointer-events: none;
			}
			.content {
				position: relative;
				z-index: 1;
				width: min(43rem, 100%);
			}
			.brand {
				display: flex;
				align-items: center;
				gap: 1rem;
				margin-bottom: 2.4rem;
			}
			.brand-lockup {
				display: inline-flex;
				align-items: center;
				gap: 1.1rem;
			}
			.brand-logo {
				width: 9.5rem;
				height: auto;
				display: block;
			}
			.brand-go {
				color: var(--go);
				font-size: 3.6rem;
				font-weight: 800;
				line-height: .85;
				text-transform: uppercase;
			}
			.brand-name {
				color: var(--fg);
				font-size: 3.6rem;
				font-weight: 800;
				line-height: .85;
				text-transform: uppercase;
			}
			.mascot {
				position: absolute;
				z-index: 1;
				right: 5.1rem;
				top: 9rem;
				width: 14rem;
				height: auto;
				filter: drop-shadow(0 1.8rem 2.4rem rgba(0, 0, 0, .45));
				pointer-events: none;
			}
			h1 {
				margin: 0 0 1.05rem;
				font-size: 4.1rem;
				line-height: .96;
				letter-spacing: 0;
				text-transform: uppercase;
				text-wrap: balance;
			}
			h1 .accent {
				color: var(--pink);
				display: inline;
				white-space: nowrap;
			}
			.one-line {
				white-space: nowrap;
			}
			p {
				margin: 0 0 1rem;
				color: var(--text-muted);
				line-height: 1.7;
				font-size: 1.05rem;
			}
			dl {
				margin: 1.5rem 0;
				display: grid;
				border: 1px solid var(--soft-line);
				border-radius: .75rem;
				background: rgba(3, 8, 16, .58);
			}
			.meta {
				padding: .95rem 1rem;
				border-top: 1px solid var(--soft-line);
			}
			.meta:first-child {
				border-top: 0;
			}
			dt {
				margin-bottom: .25rem;
				color: var(--text-dim);
				font-size: .82rem;
				text-transform: uppercase;
				letter-spacing: 0;
			}
			dd {
				margin: 0;
				overflow-wrap: anywhere;
			}
			a.button {
				display: inline-flex;
				align-items: center;
				justify-content: center;
				margin-top: .5rem;
				min-height: 2.9rem;
				padding: .78rem 1.15rem;
				border: 1px solid rgba(252, 15, 192, .46);
				border-radius: .38rem;
				background:
					linear-gradient(180deg, rgba(255, 255, 255, .06), rgba(255, 255, 255, .02)),
					rgba(3, 8, 16, .72);
				color: #f6f8fb;
				font-weight: 700;
				text-decoration: none;
				box-shadow:
					inset 0 -2px 0 rgba(252, 15, 192, .42),
					0 .85rem 2.2rem rgba(0, 0, 0, .2);
				transition: border-color .15s ease, background .15s ease, transform .15s ease;
			}
			form {
				display: grid;
				gap: .85rem;
				width: min(24rem, 100%);
				margin-top: 1.4rem;
			}
			input {
				min-height: 2.9rem;
				padding: .78rem .9rem;
				border: 1px solid rgba(255, 255, 255, .18);
				border-radius: .38rem;
				background: rgba(3, 8, 16, .72);
				color: #f6f8fb;
				font: inherit;
			}
			button {
				min-height: 2.9rem;
				padding: .78rem 1.15rem;
				border: 1px solid rgba(252, 15, 192, .46);
				border-radius: .38rem;
				background: linear-gradient(180deg, rgba(255, 255, 255, .06), rgba(255, 255, 255, .02)), rgba(3, 8, 16, .72);
				color: #f6f8fb;
				font: inherit;
				font-weight: 700;
				cursor: pointer;
				box-shadow: inset 0 -2px 0 rgba(252, 15, 192, .42), 0 .85rem 2.2rem rgba(0, 0, 0, .2);
			}
			a.button:hover {
				border-color: rgba(69, 200, 255, .75);
				background:
					linear-gradient(180deg, rgba(255, 255, 255, .08), rgba(255, 255, 255, .03)),
					#272727;
				transform: translateY(-1px);
			}
			code {
				padding: .15rem .35rem;
				border-radius: .3rem;
				background: rgba(255, 255, 255, .09);
				color: #eef9f7;
			}
			.note {
				margin-top: 1.25rem;
				font-size: .95rem;
				color: #aebdcb;
			}
			@media (max-width: 52rem) {
				body {
					align-items: flex-start;
				}
				main {
					min-height: auto;
					padding: 2rem 1.25rem;
				}
				main::after {
					opacity: .28;
					right: -18rem;
				}
				.mascot {
					right: -1.5rem;
					top: 2.6rem;
					width: 9rem;
					opacity: .38;
				}
				h1 {
					font-size: 2.75rem;
				}
				.brand {
					margin-bottom: 1.7rem;
				}
				.brand-go {
					font-size: 2.9rem;
				}
			}
			@media (max-width: 30rem) {
				h1 {
					font-size: 2.15rem;
				}
				.brand-logo {
					width: 7.2rem;
				}
				.brand-lockup {
					gap: .75rem;
				}
				.brand-go {
					font-size: 2.25rem;
				}
				.mascot {
					display: none;
				}
			}
		</style>
	</head>
	<body>
		<main>
			<img class="mascot" src="/brand/lulalaby-cat.png" alt="" aria-hidden="true">
			<div class="content">
				<div class="brand">
					<div class="brand-lockup">
						<img class="brand-logo" src="${escapeHtml(config.brandLogoUrl)}" alt="${escapeHtml(config.brandLogoAlt)}">
						<span class="brand-name">${escapeHtml(config.siteName.replace("Go", "").trim())}</span> <span class="brand-go">GO</span>
					</div>
				</div>
				${body}
			</div>
		</main>
	</body>
</html>`,
		{
			status,
			headers: {
				"Cache-Control": "no-store",
				"Content-Type": "text/html; charset=utf-8",
				"Content-Security-Policy":
					"default-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; img-src https: data:; object-src 'none'; script-src 'none'; style-src 'unsafe-inline'",
				"Permissions-Policy": "camera=(), geolocation=(), microphone=()",
				"Referrer-Policy": "no-referrer",
				"X-Content-Type-Options": "nosniff",
				"X-Frame-Options": "DENY",
			},
		},
	);
}

export function homepage(config: SiteConfig, pageUrl: string): Response {
	const brandImageUrl = new URL(config.brandLogoUrl, pageUrl).href;
	return page(
		config,
		"Private link shortener",
		`
		<p>A small link redirector for projects, release posts, docs, and community links.</p>
		<p>Short links show the destination before leaving this site, who added the link, and when it was created. No click analytics, no cookies, no tracking pixels.</p>
	`,
		200,
		{
			description: `${config.siteName} is a privacy-first, self-hosted link shortener with transparent previews, browser extensions, an Android app, Discord integration, and CLI tools. Host your own: https://github.com/Aiko-IT-Systems/cloudflare-link-shortener`,
			imageUrl: brandImageUrl,
			pageUrl,
			siteName: config.siteName,
		},
	);
}

export function privacyPolicy(config: SiteConfig, pageUrl: string): Response {
	const brandImageUrl = new URL(config.brandLogoUrl, pageUrl).href;
	return page(
		config,
		"Privacy policy",
		`
		<h1>Privacy <span class="accent">policy</span></h1>
		<p>${escapeHtml(config.siteName)} creates and manages short links. It does not use advertising, analytics, click tracking, cookies, or telemetry.</p>
		<dl>
			<div class="meta">
				<dt>Service and hosting</dt>
				<dd>The service runs on Cloudflare Workers and uses Cloudflare KV plus SQLite-backed Durable Objects to store and coordinate the application data needed to operate it. Cloudflare may process normal technical request data while providing that infrastructure under its own privacy policy. AITSYS Go stores link destinations, slugs, optional settings, public creator names, ownership, and preview metadata, including a bounded list of public image/video URLs for Discord preview galleries. A short link and its preview details may be publicly visible. Issued API tokens are stored only as hashes.</dd>
			</div>
			<div class="meta">
				<dt>Preview fetching</dt>
				<dd>The Worker fetches a public destination page when a link is created, when an authorised person refreshes metadata, and when a public Instagram short link has metadata older than three days. The source sees a Worker request, not the visitor's IP address. AITSYS Go does not proxy or rehost social media and does not log clicks.</dd>
			</div>
			<div class="meta">
				<dt>Link passwords and abuse prevention</dt>
				<dd>Password-protected links store a randomly salted, keyed cryptographic verifier, not the password itself. Older plaintext records are upgraded after a successful unlock. Management APIs reveal only whether protection exists and never return password material. To limit guessing without globally locking a link, the Worker derives a keyed one-way identifier from the requesting network address and keeps failure state separately for that requester and link. The raw address is not stored in this state, which is automatically deleted after its 15-minute window or a cooldown of at most one hour.</dd>
			</div>
			<div class="meta">
				<dt>Browser extension and Android app</dt>
				<dd>The browser extension stores its configured API base URL and issued user token in browser extension storage, which is not encrypted. It sends the selected page URL and entered fields only to that configured API. The Android app stores its issued token encrypted with Android Keystore, excludes it from Android backup, and keeps ordinary settings and cached public branding locally. It sends entered link data or shared URLs only to the configured API. Both clients fetch public branding metadata from that API. Google Play-distributed Android installs use Google Play's in-app update service. Google Play processes device metadata, the installed app version, and installed module or asset-pack information to check for and install updates; AITSYS Go does not receive that update-check data. Sideloaded builds do not receive updates through this service.</dd>
			</div>
			<div class="meta">
				<dt>Discord and distribution</dt>
				<dd>Discord user IDs are used for ownership checks and Discord usernames are stored as public authors. Multi-link Discord batches temporarily retain pending URLs and the invoking user ID for up to 15 minutes. Browser extension stores and Google Play distribute application packages under their own privacy policies; AITSYS Go does not receive store account data merely because an app is installed.</dd>
			</div>
			<div class="meta">
				<dt>Your choices</dt>
				<dd>You can revoke an issued token, disable a link, or ask the administrator to remove an account. Account removal revokes active tokens but retains existing public links so another account cannot inherit them. For privacy questions or data requests, contact <a href="mailto:${escapeHtml(config.privacyEmail)}">${escapeHtml(config.privacyEmail)}</a>.</dd>
			</div>
		</dl>
		<p class="note">The Android app can optionally require the device's biometric authentication or device PIN, pattern, or password. It does not create, store, or transmit an app-specific passcode.</p>
	`,
		200,
		{
			description: `${config.siteName} privacy policy: links, account tokens, Discord interactions, browser extensions, Android storage, and Cloudflare hosting — with no advertising, analytics, click tracking, cookies, or telemetry. Self-host: https://github.com/Aiko-IT-Systems/cloudflare-link-shortener`,
			imageUrl: brandImageUrl,
			pageUrl,
			siteName: config.siteName,
		},
	);
}

export function splash(
	config: SiteConfig,
	record: LinkRecord,
	pageUrl: string,
): Response {
	const label = record.embedTitle ?? record.title ?? record.destinationUrl;
	const description =
		record.embedDescription ??
		`Short link to ${record.destinationUrl}. No click analytics, cookies, or tracking pixels.`;
	return page(
		config,
		label,
		`
		<h1>Leaving <span class="accent">GO</span></h1>
		<p>This short link points to the destination below. Nothing is tracked here: no click counter, no cookies, and no analytics storage.</p>
		<dl>
			<div class="meta">
				<dt>Destination</dt>
				<dd>${escapeHtml(record.destinationUrl)}</dd>
			</div>
			<div class="meta">
				<dt>Added by</dt>
				<dd>${escapeHtml(record.creator)}</dd>
			</div>
			<div class="meta">
				<dt>Created</dt>
				<dd>${escapeHtml(new Date(record.createdAt).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" }))} UTC</dd>
			</div>
		</dl>
		<a class="button" href="${escapeHtml(record.destinationUrl)}" rel="noreferrer">Continue to destination</a>
	`,
		200,
		{
			description,
			imageUrl: record.embedImageUrl,
			videoUrl: record.embedVideoUrl,
			videoWidth: record.embedVideoWidth,
			videoHeight: record.embedVideoHeight,
			pageUrl,
			siteName: record.embedSiteName,
			suppressSocialPreview: record.suppressSocialPreview,
			discordComponentEmbed: discordComponentEmbed(config, record, pageUrl),
		},
	);
}

export function unavailable(config: SiteConfig, record: LinkRecord): Response {
	return page(
		config,
		"Link unavailable",
		`
		<h1 class="one-line">Link <span class="accent">disabled</span></h1>
		<p>The short link <code>/${escapeHtml(record.slug)}</code> exists, but it is no longer available.</p>
		${record.disabledReason ? `<p class="note">${escapeHtml(record.disabledReason)}</p>` : ""}
	`,
		410,
	);
}

export function expired(config: SiteConfig, record: LinkRecord): Response {
	return page(
		config,
		"Link expired",
		`
		<h1 class="one-line">Link <span class="accent">expired</span></h1>
		<p>The short link <code>/${escapeHtml(record.slug)}</code> exists, but its expiry time has passed.</p>
		${record.expiresAt ? `<p class="note">Expired at ${escapeHtml(new Date(record.expiresAt).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" }))} UTC.</p>` : ""}
	`,
		410,
		{ suppressSocialPreview: record.suppressSocialPreview },
	);
}

export function passwordPrompt(
	config: SiteConfig,
	record: LinkRecord,
	invalid = false,
	retryAfterSeconds?: number,
): Response {
	const response = page(
		config,
		"Password required",
		`
		<h1 class="one-line">Password <span class="accent">required</span></h1>
		<p>The short link <code>/${escapeHtml(record.slug)}</code> is protected. Enter the password to view the destination splash.</p>
		${invalid ? `<p class="note">That password did not match.</p>` : ""}
		<form method="post" action="/${escapeHtml(record.slug)}">
			<input type="password" name="password" placeholder="Password" autocomplete="current-password" required>
			<button type="submit">Unlock link</button>
		</form>
	`,
		retryAfterSeconds ? 429 : invalid ? 401 : 200,
		{ suppressSocialPreview: true },
	);
	if (retryAfterSeconds)
		response.headers.set("Retry-After", String(retryAfterSeconds));
	return response;
}

export function notFound(config: SiteConfig): Response {
	return page(
		config,
		"Link not found",
		`
		<h1 class="one-line">Link <span class="accent">not found</span></h1>
		<p>That short link does not exist, or it was typed with an extra character hiding somewhere.</p>
		<a class="button" href="/">Back home</a>
	`,
		404,
	);
}

export function robots(): Response {
	return new Response("User-agent: *\nDisallow: /\n", {
		headers: {
			"Content-Type": "text/plain; charset=utf-8",
		},
	});
}
