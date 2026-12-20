import { profilesToCsvString } from "./lib/csv.mjs";
import { csvResponse, errorResponse, HttpError, jsonResponse, parseJsonBody } from "./lib/http.mjs";

export async function handler(event) {
  if (event.httpMethod !== "POST") {
    return jsonResponse(405, { detail: "Method not allowed" });
  }
  try {
    const body = parseJsonBody(event);
    if (!Array.isArray(body.profiles) || body.profiles.length === 0) {
      throw new HttpError(400, "profiles array is required.");
    }
    const csvText = profilesToCsvString(body.profiles);
    return csvResponse(csvText, "linkedin_profiles.csv");
  } catch (err) {
    return errorResponse(err);
  }
}
