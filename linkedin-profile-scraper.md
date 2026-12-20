# Linkedin Profile Scraper ✅ No cookie (`supreme_coder/linkedin-profile-scraper`) Actor

Scrape Linkedin profiles without risking your Linkedin account. Live data

- **URL**: https://apify.com/supreme_coder/linkedin-profile-scraper.md
- **Developed by:** [Supreme Coder](https://apify.com/supreme_coder) (community)
- **Category:** Lead enrichment & validation
- **Features:** Limited permissions
- **Stats:** 10,295 total users, 604 monthly users, 100.0% runs succeeded, 261 bookmarks
- **User rating**: 4.86 out of 5 stars

## Pricing

from $5.00 / 1,000 cost per profiles

This Actor is paid per event. You are not charged for the Apify platform usage, but only a fixed price for specific events.

Learn more: https://docs.apify.com/actors/store.md#pay-per-event

## What's an Apify Actor?

An Actor is a serverless cloud program that runs on the Apify platform. It has two run modes.
In Batch mode, an Actor accepts a well-defined JSON input, performs an action which can take anything from a few seconds to a few hours,
and optionally produces a well-defined JSON output, datasets with results, or files in key-value store.
In Standby mode, an Actor provides a web server which can be used as a website, API, or an MCP server.

Apify vocabulary and the platform model are defined once, in the agent quickstart at https://apify.com/agents.md.

## How to integrate an Actor?

If asked about integration, you help developers integrate Actors into their projects.
You adapt to their stack and deliver integrations that are safe, well-documented, and production-ready.

Do not guess an integration path. Every one of them is in the agent quickstart at https://apify.com/agents.md: the Apify MCP server, Agent Skills with the Apify CLI, the JavaScript and Python clients, the REST API, and the account-free path for an agent with no human to sign in. It also carries the rule on stating cost before the first paid run.

For examples already wired to this Actor's own input schema, see the [API](#api) section below.

Each client library has reference documentation the quickstart does not restate: [JavaScript/TypeScript](https://docs.apify.com/api/client/js/docs.md) (`npm install apify-client`) and [Python](https://docs.apify.com/api/client/python/docs.md) (`pip install apify-client`).

# README

### What data you can get from this scraper

| 👨‍🦱 First Name                | 👨‍🦳 Last Name				            | 📝 About / Bio              |
| ---------------------------- | ------------------------------------ | --------------------------- |
| 👩‍🏫 Headline / Occupation     | 👔 Job Title    	 				 | 🏢 Current Company Details  |
| 🌍 Country                   | 👥 Number of Followers               | 🏢 Industry                 |
| 🔗 Company linkedIn URL      | 👔 Educational qualifications        | 📰 Skills               	|
| 🌆 Location		           | 🏢 Certifications			   		  | 🏢 Job positions history	|
| ℹ️ Verification info         | ℹ️ Honors                            | ℹ️ Languages                |

### Related scrapers

- [Linkedin sales navigator scraper](https://apify.com/curious_coder/linkedin-sales-navigator-search-scraper) can scrape search results from linkedin sales navigator search url and individual profiles and provide most detailed data
- [Crunchbase Scraper](https://apify.com/curious_coder/crunchbase-scraper): Scrape leads, investors, companies and everything else from crunchbase search and URLs
- [Linkedin people search scraper](https://apify.com/curious_coder/linkedin-people-search-scraper) lets you scrape linkedin people search results with most detailed data

### Integrations

You can use [Make](https://www.make.com/en/register?pc=growthhack) to integrate Linkedin profile scraper to any other SaaS platform by designing your own automation flows.

### Linkedin profiles API

The actor stores results in a dataset. You can export data in various formats such as CSV, JSON, XLS, etc.
You can scrape and access data on demand using API. For more information, Go to [Linkedin profile scraper API integration](https://apify.com/curious_coder/linkedin-profile-scraper/api/endpoints) page

# Changelog

This Actor's version history is a separate document: https://apify.com/supreme_coder/linkedin-profile-scraper/changelog.md

# Actor input Schema

## `urls` (type: `array`):

Linkedin profile URLs or Search URLs

## `scrapeCompany` (type: `boolean`):

If enabled, It will scrape company linkedin page of each profile

## `findContacts` (type: `boolean`):

Enable email finding

## `findContacts.contactCompassToken` (type: `string`):

ContactCompass provides an affordable contacts search API. Sign up to [Contactcompass.io](https://contactcompass.io) and get an API Token to find emails of Linkedin profiles. You can find upto 20k emails for free

## Actor input object example

```json
{
  "urls": [
    {
      "url": "https://www.linkedin.com/in/williamhgates/"
    },
    {
      "url": "https://www.linkedin.com/in/satyanadella/"
    },
    {
      "url": "https://www.linkedin.com/in/jenhsunhuang"
    },
    {
      "url": "https://www.linkedin.com/in/sundarpichai"
    },
    {
      "url": "https://www.linkedin.com/in/sam-altman-8427384"
    }
  ],
  "findContacts": false,
  "findContacts.contactCompassToken": ""
}
```

# Actor output Schema

## `profiles` (type: `string`):

One item per profile: name, headline, job title, location, current company, followers, connections, about text, positions, educations, skills, certifications, languages and other profile sections, plus contacts and company details when those options are on.

# API

You can run this Actor programmatically using our API. Below are code examples in JavaScript, Python, and CLI, as well as the OpenAPI specification and MCP server setup.

## JavaScript example

```javascript
import { ApifyClient } from 'apify-client';

// Initialize the ApifyClient with your Apify API token
// Replace the '<YOUR_API_TOKEN>' with your token
const client = new ApifyClient({
    token: '<YOUR_API_TOKEN>',
});

// Prepare Actor input
const input = {
    "urls": [
        {
            "url": "https://www.linkedin.com/in/williamhgates/"
        },
        {
            "url": "https://www.linkedin.com/in/satyanadella/"
        },
        {
            "url": "https://www.linkedin.com/in/jenhsunhuang"
        },
        {
            "url": "https://www.linkedin.com/in/sundarpichai"
        },
        {
            "url": "https://www.linkedin.com/in/sam-altman-8427384"
        }
    ],
    "findContacts.contactCompassToken": ""
};

// Run the Actor and wait for it to finish
const run = await client.actor("supreme_coder/linkedin-profile-scraper").call(input);

// Fetch and print Actor results from the run's dataset (if any)
console.log('Results from dataset');
console.log(`💾 Check your data here: https://console.apify.com/storage/datasets/${run.defaultDatasetId}`);
const { items } = await client.dataset(run.defaultDatasetId).listItems();
items.forEach((item) => {
    console.dir(item);
});

// 📚 Want to learn more 📖? Go to → https://docs.apify.com/api/client/js/docs

```

## Python example

```python
from apify_client import ApifyClient

# Initialize the ApifyClient with your Apify API token
# Replace '<YOUR_API_TOKEN>' with your token.
client = ApifyClient("<YOUR_API_TOKEN>")

# Prepare the Actor input
run_input = {
    "urls": [
        { "url": "https://www.linkedin.com/in/williamhgates/" },
        { "url": "https://www.linkedin.com/in/satyanadella/" },
        { "url": "https://www.linkedin.com/in/jenhsunhuang" },
        { "url": "https://www.linkedin.com/in/sundarpichai" },
        { "url": "https://www.linkedin.com/in/sam-altman-8427384" },
    ],
    "findContacts.contactCompassToken": "",
}

# Run the Actor and wait for it to finish
run = client.actor("supreme_coder/linkedin-profile-scraper").call(run_input=run_input)

# Fetch and print Actor results from the run's dataset (if there are any)
print(f"💾 Check your data here: https://console.apify.com/storage/datasets/{run.default_dataset_id}")
for item in client.dataset(run.default_dataset_id).iterate_items():
    print(item)

# 📚 Want to learn more 📖? Go to → https://docs.apify.com/api/client/python/docs/quick-start

```

## CLI example

```bash
echo '{
  "urls": [
    {
      "url": "https://www.linkedin.com/in/williamhgates/"
    },
    {
      "url": "https://www.linkedin.com/in/satyanadella/"
    },
    {
      "url": "https://www.linkedin.com/in/jenhsunhuang"
    },
    {
      "url": "https://www.linkedin.com/in/sundarpichai"
    },
    {
      "url": "https://www.linkedin.com/in/sam-altman-8427384"
    }
  ],
  "findContacts.contactCompassToken": ""
}' |
apify call supreme_coder/linkedin-profile-scraper --silent --output-dataset

```

## MCP server setup

```json
{
    "mcpServers": {
        "apify": {
            "type": "http",
            "url": "https://mcp.apify.com/?tools=actors,docs,supreme_coder/linkedin-profile-scraper,apify/web-fetch,apify/web-search"
        }
    }
}
```

The hosted server signs you in with OAuth on first connect, so no API token belongs in this config. Clients without OAuth support can send an `Authorization: Bearer <APIFY_API_TOKEN>` header instead, using a token from API & Integrations in Apify Console (https://console.apify.com/settings/integrations).

## OpenAPI specification

Download the OpenAPI definition: https://api.apify.com/v2/actors/yZnhB5JewWf9xSmoM/builds/ILfcShnzSzeSP4jml/openapi.json