# SecureShip WhatsApp Bot — Full Implementation & Response Guide

This document details every flow, state transition, and exact WhatsApp response implemented in:
- [services/whatsappWebClient.ts](file:///c:/dev/SecureShip/backend/services/whatsappWebClient.ts) (`whatsapp-web.js` + `@lid` / `@c.us` JID handling)
- [services/whatsappService.ts](file:///c:/dev/SecureShip/backend/services/whatsappService.ts) (message formatting & delivery)
- [services/whatsappSession.ts](file:///c:/dev/SecureShip/backend/services/whatsappSession.ts) (Redis + in-memory session state & Nigerian bank lookup)
- [services/whatsappQueue.ts](file:///c:/dev/SecureShip/backend/services/whatsappQueue.ts) (complete bot router & state machine)
- [services/vendorProvider.ts](file:///c:/dev/SecureShip/backend/services/vendorProvider.ts) (30s seller onboarding, `@username`, Store Links & Product Links)
- [lib/magicLink.ts](file:///c:/dev/SecureShip/backend/lib/magicLink.ts) (one-time WhatsApp login links, SHA-256 at rest)
- [lib/cookies.ts](file:///c:/dev/SecureShip/backend/lib/cookies.ts) (`HttpOnly` web session cookies)

---

## 1. Main Menu (`hi`, `hello`, `menu`, `0`, `cancel`)
Sending any greeting or `0` resets the user's session and replies:

> 🛡️ **SecureShip — Safe WhatsApp Escrow & Scam Shield**
>
> Reply with a number:
> **1.** 🔍 Check a Seller, Link or Receipt
> **2.** 🔒 Buy Safely (Lock Money in Escrow)
> **3.** 🏪 Sell & Get Paid (30-Sec Setup / My Links)
> **4.** 🔗 Create a Product Payment Link
> **5.** 📦 My Orders & Deliveries
> **6.** 🔐 Set or Change My 4-Digit Release PIN
> **7.** 💻 Open My Web Dashboard

---

## 2. Option `1` — Scam Shield (Pre-Payment Forensics)
1. **User sends `1`**
   - **Bot replies**:
     > 🔍 **Scam Shield Ready**
     > Forward or paste any:
     > • Suspicious link / website
     > • 10-digit bank account
     > • Seller phone number
     > • Bank receipt screenshot or APK file
2. **User sends a URL / 10-digit account / phone / image / APK**:
   - **URL**: Checks RDAP domain age (`< 30 days`), Levenshtein typosquatting (`nelfund.gov.ng`, Nigerian banks), URL shorteners, and Crowd Scammer Ledger → replies `🔍 URL Scan: SAFE | SUSPICIOUS | MALICIOUS (Risk X/100)`.
   - **10-digit Account or Phone**: Checks SHA-256 Crowd Scammer Ledger → replies `🚨 DANGER` with fraud count or `✅ 0 fraud reports`.
   - **Receipt Screenshot**: Scans bytes/EXIF for editing software (`Canva`, `PixelLab`, `Photoshop`, `PicsArt`) → replies `🧾 Receipt Forensics: SAFE | SUSPICIOUS | MALICIOUS`.
   - **APK / File**: Checks magic bytes (`PK\x03\x04` / `AndroidManifest.xml`, `MZ`) → blocks disguised `.apk` malware.

---

## 3. Option `2` — Buy Safely (Guided or 1-Line Escrow)
### Path A: Guided Step-by-Step
1. **User sends `2`** → Bot asks: *"What are you buying?"*
2. **User sends item** (e.g. `iPhone 11 Screen`) → Bot asks: *"What is the seller's phone number or @username?"*
3. **User sends seller** (e.g. `08031234567` or `@musagadgets`) → Bot asks: *"How much are you paying in Naira?"*
4. **User sends amount** (e.g. `45000`) → Bot creates `EscrowDeal`, provisions a single-use virtual account, and replies to **both** buyer and seller:
   - **To Buyer**:
     > 🔒 **Escrow Deal Locked: #SS-1042**
     > Item: **iPhone 11 Screen**
     > Price: ₦45,000 | Escrow Fee: ₦900 | **Total to Pay: ₦45,900**
     > 🏦 **Pay into this Single-Use Account:**
     > Bank: **Wema Bank (SecureShip Escrow)** | Account No: **900XXXXXXX**
   - **To Seller**:
     > 🔔 **#SS-1042 | NEW ORDER (₦45,000)**
     > ⚠️ **Do NOT dispatch yet.** Wait for our "Funds Verified & Locked" alert.

### Path B: 1-Line Shortcut
Sending `"Buying iPhone 11 screen from 08031234567 for 45000"` skips the prompts and locks the deal immediately.

---

## 4. Option `3` — Sharp 30-Second Seller Onboarding
*(Works for any buyer who wants to start selling on the same WhatsApp number.)*

1. **User sends `3`** (or `sell` / `onboard`):
   - If already onboarded: immediately displays their `@username`, verified bank account, **Store Link**, and **1-Tap Order Board URL**.
   - If new:
     - **Step 1 (`ONBOARD_NAME`)**: *"🏪 30-Second Seller Setup — What is your Business Name (or your full name)?"*
     - **Step 2 (`ONBOARD_USERNAME`)**: *"Pick a unique @username (letters/numbers only, e.g. `musagadgets`):"* (checks uniqueness & reserved words live).
     - **Step 3 (`ONBOARD_BANK`)**: *"Send your Bank Name & 10-digit Account Number (e.g. `GTBank 0123456789` or `OPay 8031234567`):"*
       - Automatically maps Nigerian bank names (`GTBank`, `OPay`, `PalmPay`, `Moniepoint`, `Kuda`, `Access`, `UBA`, `Zenith`, `First Bank`, `Fidelity`, `Wema`, `Stanbic`, `Sterling`, `Union`, `Ecobank`, `FCMB`) to their CBN bank code.
       - Runs Bank Account Name Enquiry, creates `User` + `VendorProfile`, and replies:
         > 🎉 **Seller Account Activated!**
         > Username: **@musagadgets**
         > Verified Name: **MUSA IBRAHIM**
         > 🔗 **Your Store Link:** `https://wa.me/234...?text=ORDER%20FROM%20%40musagadgets`
         > 📋 **1-Tap Order Board:** `https://yadakbot.muftipay.com/v/<token>`

---

## 5. Option `4` — Create a Product Payment Link
1. **User sends `4`** (or `link`):
   - If not onboarded yet, routes through 30s onboarding first.
   - **Step 1 (`CREATE_PRODUCT_ITEM`)**: *"What product or service are you selling?"*
   - **Step 2 (`CREATE_PRODUCT_PRICE`)**: *"What is the price in Naira?"*
2. **Bot replies with a ready-to-share Product Link**:
   - `https://wa.me/<bot>?text=BUY%20iPhone%2011%20Screen%20FROM%20%40musagadgets%20FOR%2045000`
3. **When a buyer taps that link**, WhatsApp pre-fills `BUY iPhone 11 Screen FROM @musagadgets FOR 45000`. As soon as the buyer hits Send, SecureShip immediately generates the single-use virtual account and alerts both parties!

---

## 6. Option `5` (`orders`) & Delivery / PIN Release
1. **Seller sends `5` or `orders`**:
   - Lists `Paid - Ready`, `Out for Delivery`, and `Completed` orders as numbered items plus the **1-Tap Order Board** link.
   - Replying with the item number (e.g. `1`) or swipe-replying `"sent"` on the order alert marks the deal `DISPATCHED` and notifies the buyer.
2. **Buyer replies with their 4-digit Release PIN**:
   - Atomically unlocks funds via `SELECT ... FOR UPDATE`, credits `PLATFORM_FEE` with an NRS numbered receipt (`NRS-INV-...`), disburses payout to the seller's bank, and notifies both buyer and seller.

---

## 7. Option `7` (`web`, `dashboard`, `app`) — Passwordless Web Dashboard Login
1. **User sends `7` or `web` / `dashboard` / `app`**:
   - The bot looks up the `User` by the sender's normalized WhatsApp phone.
   - If no account exists yet, it replies: *"We couldn't find an account on this WhatsApp number yet. Reply 2 to buy safely or 3 to set up selling, then send web again."*
2. **Account found**:
   - The bot creates a `LoginToken` row containing only the SHA-256 hash of a 32-byte random token, bound to the phone number, expiring in **10 minutes**.
   - Any earlier unused login links for the same account are invalidated, so only the newest link works.
   - The bot replies:
     > 💻 **Your SecureShip Web Dashboard**
     > Open this private link on the device where you want to sign in:
     > `https://bot.codegit.tech/login#token=<one-time-token>`
     > It expires in 10 minutes and can only be used once. Never forward it — anyone with the link can open your account.
3. **Web confirmation** (`/login`):
   - The token lives in the URL **fragment** (`#token=...`), so it is never sent to the server in a request line, Referer header, or link-preview fetch.
   - The page shows a *"Finish signing in"* confirmation button. Clicking it sends `POST /api/v1/auth/magic/consume`.
   - The token is consumed atomically (`usedAt` set once), checked against the current phone on file, and exchanged for:
     - `ss_access` — 2-hour JWT in an `HttpOnly; Secure; SameSite=Lax` cookie
     - `ss_refresh` — 90-day rotating refresh token in an `HttpOnly` cookie
   - Tokens are never returned in the response body. The browser never sees them.
   - Successful login redirects to `/dashboard`; the dashboard checks `/api/v1/auth/me` and silently refreshes once before redirecting to `/login`.
4. **Web-initiated requests**:
   - `/login` also accepts a WhatsApp phone number and calls `POST /api/v1/auth/magic/request` (rate-limited, neutral response). If the number belongs to an active account, the bot sends the same one-time link in WhatsApp.
5. **Session rules**:
   - Magic-link login does **not** bump `tokenVersion`, so a user can stay signed in on multiple devices.
   - The Profile tab's *"Log out of all devices"* calls `POST /api/v1/auth/logout`, revoking all refresh tokens and bumping `tokenVersion`.
   - Releasing escrow funds, changing payout details, or changing the Release PIN still requires the 4-digit Release PIN / fresh WhatsApp confirmation; a web session alone cannot move money.
   - Staff accounts (`ADMIN` / `SUPER_ADMIN`) should continue to use password + 2FA; magic links are for buyer/seller accounts.
