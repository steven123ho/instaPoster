# Instagram Poster

A small web app that lets you post single photos or carousels to Instagram without opening the Instagram app.

## What it does

- Connects to your Instagram Business or Creator account via Meta login
- Lets you upload multiple photos, drag to reorder them, and write a caption
- Publishes the post directly through the Instagram Graph API

## Requirements

- A Meta app with **Facebook Login** and the **Instagram Graph API** product enabled
- The connected Instagram account must be an **Instagram Business or Creator** account linked to a Facebook Page
- Your app must request and be approved for these permissions:
  - `instagram_basic`
  - `instagram_content_publish`
  - `pages_show_list`
  - `pages_read_engagement`
- The server must run on a **public HTTPS URL** while posting, because Instagram pulls the images from that URL. For local development, use a tunnel such as [ngrok](https://ngrok.com/).

## Setup

1. Copy `.env.example` to `.env` and fill in your details:

   ```bash
   copy .env.example .env
   ```

2. Install dependencies:

   ```bash
   npm install
   ```

3. Add `https://your-public-url/auth/callback` to your Meta app's **Valid OAuth Redirect URIs**.

4. Start the server:

   ```bash
   npm start
   ```

5. If running locally, expose it publicly:

   ```bash
   ngrok http 3001
   ```

   Then update `PUBLIC_URL` in `.env` to the HTTPS URL ngrok gives you and restart the server.

6. Open the public URL in a browser, connect your Instagram account, upload photos, and click **Post**.
