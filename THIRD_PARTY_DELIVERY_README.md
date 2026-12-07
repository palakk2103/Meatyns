# Third-party delivery (Delhivery Direct Intracity, contract V6)

Each city is set to **Own delivery** or **Third-party delivery**:
- Admin: *Delivery Management → City Delivery Method* (all cities)
- Seller: *Delivery Method* (their own store's city only)

Cities come from approved stores, so a new city appears on its own and starts as Own delivery. Nothing about cities is hard-coded.

## How an order is routed
1. When an order is placed, it copies its city's method (`order.deliveryFulfillment`). A later change to the setting only affects orders placed after it.
2. **Own delivery:** no change from before (rider broadcast, timeouts, OTP).
3. **Third-party:** when the seller accepts, the order is **not** broadcast to riders. It is sent to Delhivery (Create Order) in the background only once the seller marks it **Packed**. Riders can't list, open or accept it, and admin can't assign a rider to it.
4. Status comes back through the webhook `POST /api/webhooks/delhivery` (checked with `X-Api-Key`) and through polling (Track API every 60s). Mapping: `agent_assigned → DELIVERY_ASSIGNED`, `at_pickup → PICKUP_READY`, `out_for_delivery / at_stopN / at_delivery → OUT_FOR_DELIVERY`, `order_delivered → DELIVERED` (normal settlement; rider payout is N/A). Status only moves forward, so duplicate or late updates are ignored.
5. Any cancellation on our side (customer, admin, seller timeout, all items unavailable) also calls Delhivery Cancel Order.
6. If Delhivery cancels on its own (for example, no rider), the order goes back to "waiting for delivery" and admin or the seller can **Send to Delhivery again**.
7. The customer gets a 4-digit code to give the Delhivery rider, plus a live-tracking link.

## Customer delivery fee (third-party city)
- Fee = Delhivery quote (rounded up) + `THIRD_PARTY_FEE_MARKUP` (default 0). Our km, slab and zone fees are not used, and free-delivery coupons do not waive it.
- Express is not offered; Normal and Advance are.
- Address not serviceable: checkout is refused. Quote API down or slow: our own delivery fee is charged.
- A quote is cached for 10 minutes (per server process).

## Advance orders (all cities)
- The seller accepts the booking; the order then waits and no rider is alerted.
- `SCHEDULED_PREP_LEAD_MINUTES` (default 60) before the slot the seller gets a reminder popup and notification. **Accept & Pack** starts the normal flow.
- An unanswered reminder does not cancel the order.
- Still unanswered 30 minutes before the slot (`SCHEDULED_ADMIN_ALERT_MINUTES`): admin alert with the store's number.
- No rider after the normal attempts: not cancelled; the search repeats every `SCHEDULED_RIDER_RETRY_MINUTES` (default 3) and admins are alerted. Riders who missed or rejected it are offered it again each round.

## Failures and duplicates
- An atomic claim (`status → CREATING`) runs before each create call, so concurrent calls make one Delhivery order.
- Delhivery error 5xx/429 → automatic retry with backoff (1, 2, 4, 8, 16 min; at most 5 attempts). 4xx → marked FAILED and shown to admin.
- Timeout or no answer → **not retried automatically** (Delhivery may already have the order). Admin checks the Delhivery dashboard and then retries.

## Setup (sandbox now)
Add these to `backend/.env` (see `.env.example`): `DELHIVERY_CLIENT_ID`, `DELHIVERY_CLIENT_SECRET`, `DELHIVERY_CLIENT_CODE`, with `DELHIVERY_ENV=sandbox`.
For webhooks, also set `DELHIVERY_WEBHOOK_URL` (public HTTPS URL of `/api/webhooks/delhivery`) and `DELHIVERY_WEBHOOK_API_KEY` (a random secret). Without them, status comes from polling only.
Then use **Test connection** on the admin page.

## Go-live
Set the live keys, then set `DELHIVERY_ENV=production` **and** `DELHIVERY_ALLOW_PRODUCTION=true`. Without the second variable, production URLs stay blocked.

## Tests
`backend/__tests__/third-party-delivery.integration.test.js` runs against a local MongoDB replica set and a fake Delhivery server (34 cases). It refuses to run against a non-localhost DB:
```
TP_IT_MONGO_URI="mongodb://127.0.0.1:27999/tp_it?replicaSet=rs0" FIREBASE_SERVICE_ACCOUNT= FIREBASE_DATABASE_URL= npm test -- third-party-delivery
```
