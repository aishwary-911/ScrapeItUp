import { verifyApifyToken } from "./lib/apify.mjs";
import { errorResponse, HttpError, jsonResponse, parseJsonBody } from "./lib/http.mjs";

export async function handler(event) {
  if (event.httpMethod !== "POST") {
    return jsonResponse(405, { detail: "Method not allowed" });
  }
  try {
    const body = parseJsonBody(event);
    if (!body.apify_token) {
      throw new HttpError(400, "apify_token is required.");
    }
    const result = await verifyApifyToken(body.apify_token);
    return jsonResponse(200, result);
  } catch (err) {
    return errorResponse(err);
  }
}
