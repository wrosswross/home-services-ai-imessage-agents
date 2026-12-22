/**
 * The one Graph API version every Meta call uses (lead ads, connect, the
 * Conversions API, Instagram oEmbed). Meta released v27.0 on Nov 4, 2026
 * (developers.facebook.com/blog/post/2026/11/04/introducing-graph-api-v27-and-marketing-api-v27,
 * read Nov 29, 2026); its changes don't touch Login, Pages, lead forms, leads,
 * test leads, subscribed_apps, ad accounts, permissions or the Conversions API.
 * Bump it here only.
 */
export const META_GRAPH_VERSION = "v27.0";

export const META_GRAPH_BASE = `https://graph.facebook.com/${META_GRAPH_VERSION}`;
