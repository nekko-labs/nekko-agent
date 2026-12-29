/** Every HTML page the API serves, unless its route sets its own: text, inline styles and forms that post back. */
export const PAGE_POLICY = "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' https: data:; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";
