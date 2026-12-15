# The 912 Gentlemen Groomer: website

Built by Trecho Labs. Static site plus a Cloudflare Worker booking API.

```
public/index.html   site + booking widget (edit the SHOP block at the bottom of the file)
public/img/          her logo and work photos (from her Facebook page)
public/admin.html   shop's appointment list (open /admin.html, enter the admin key)
src/worker.js       booking API: open slots, saves bookings in KV, emails the shop
wrangler.jsonc      Worker config
```

## Before going live, fill in
1. **Hours and service lengths.** Services and prices come from her flyers (Haircut $35, Kids Cut $25, The Special $65). Hours and minutes per service are guesses. Update them in `public/index.html` (`SHOP`) **and** `src/worker.js` (`SERVICES`, `HOURS`). They have to match.
2. **Address.** City is set to Baxley, GA 31513. Facebook lists 147 N Main St, so confirm which address is current.
3. **Domain.** If the domain doesn't contain "912", "gentlemen" or "groomer", add it to the `LIVE` regex in index.html. Otherwise the site runs in preview mode and won't save bookings.

## Deploy (same flow as the other client sites)
```bash
npx wrangler kv namespace create BOOKINGS   # paste id into wrangler.jsonc
npx wrangler secret put ADMIN_KEY           # password for /admin.html
npx wrangler deploy
```
Or push to a GitHub repo connected to Cloudflare Workers.

**Email notifications.** Turn on Email Routing for the domain, add the shop's email as a verified destination, then fill in `SHOP_EMAIL` / `FROM_EMAIL` and the `send_email` binding. If you don't want email, delete those lines. Bookings still save and show up in /admin.html.

## How booking works
- Only open slots are shown. The server checks hours and overlaps again before saving, so two people can't book the same chair time.
- Customers can book up to 21 days out, and no later than 1 hour before a same-day slot.
- Customers change or cancel by calling or texting the shop. The shop cancels in /admin.html.
- Payment happens at the shop.
- Assumes one chair. If the shop has several barbers who each take bookings, a barber picker plus per-barber calendars would need to be added.
