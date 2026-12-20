/** Words common on websites that the English dictionaries lack. */
export const WEB_WORDS: ReadonlySet<string> = new Set(`
app apps autocomplete autofill backend backlink backlinks backorder bitcoin blockchain blog blogger bloggers blogging blogs bookable chatbot chatbots checkbox checkboxes
checkout checkouts clickable crowdfunding crowdsourcing crypto cryptocurrencies cryptocurrency customizable customisable cybersecurity dataset datasets
dropdown dropdowns dropshipping ebook ebooks ecommerce email emails emoji emojis esports faq faqs favicon fintech frontend fullscreen geolocation
hashtag hashtags homepage homepages hotspot hotspots influencer influencers inbox infographic infographics inline intranet login logins logout lookup
livestream livestreaming malware metadata microsite middleware multichannel multilingual multiplayer newsfeed newsletter newsletters offboarding omnichannel onboarding online
onsite opensource plugin plugins podcast podcasting podcasts popup popups preorder preorders prepay presale ransomware realtime rebrand rebranding
refund refundable remarketing resale responsive retargeting roadmap roadmaps scalable screenshot screenshots selfie selfies shareable signup signups sitemap sitemaps
smartphone smartphones smartwatch smartwatches spam startup startups storefront storefronts stylesheet subdomain subdomains subfolder subscriber tablet telehealth
timestamp timestamps toolkit tooltip tooltips touchscreen tradeshow typeface unboxing unsubscribe unsubscribed upcycled upcycling upload uploader uploads upsell upselling url urls
personalization personalisation lifecycle lifecycles uptime integrations discoverable embeddable prebuilt pre frictionless natively reimagine reimagined countertop countertops
codebase changelog hostname namespace serverless config repo async signin addon addons covid lockdown automations mins appt mgmt api apis rebranded ebike ebikes
username usernames vape vaping vlog vlogger vlogs waitlist walkthrough webcam webcams webhook webhooks webinar webinars webmaster webpage webpages webshop website websites wellbeing
whitepaper whitepapers widescreen wifi wishlist wishlists workflow workflows workspace workspaces yoy zipcode
`.trim().split(/\s+/));
