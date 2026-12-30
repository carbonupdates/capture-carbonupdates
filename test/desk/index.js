// Only for tests. Stands in for tags.carbonupdates.com: /desk/* goes through the private review door, the rest to the site.
export default {
  fetch(request, env) {
    const u = new URL(request.url);
    if (!u.pathname.startsWith('/desk/')) return env.CAPTURE.fetch(request);
    u.pathname = u.pathname.slice(5);
    return env.REVIEW.fetch(new Request(u, request));
  },
};
