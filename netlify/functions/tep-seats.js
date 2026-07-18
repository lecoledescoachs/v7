// Fonction serverless Netlify : lit le nombre de places restantes depuis Airtable.
// Toutes les valeurs sensibles/variables viennent des variables d'environnement Netlify —
// aucun identifiant n'est ecrit en dur dans ce fichier.
//
// Variables attendues (Site settings -> Environment variables sur Netlify) :
//   AIRTABLE_API_KEY        - jeton d'API Airtable (secret)
//   AIRTABLE_BASE_ID        - ex: appUkawqZNSgRQVqU
//   AIRTABLE_SESSIONS_TABLE - nom de la table Sessions, ex: "Sessions"
//   AIRTABLE_SESSION_ID     - identifiant de la session en cours, ex: "TEP-2026-09-05"
//
// Comportement en cas d'erreur : ne jamais faire planter le site. Toute erreur est journalisee
// (console.error, visible dans les logs Netlify Functions) et une reponse structuree est
// renvoyee ; le front-end (prepa-tep.html) retombe alors sur l'affichage generique honnete
// "Places limitees" plutot que d'afficher un chiffre errone ou de casser la page.

exports.handler = async function (event, context) {
  const AIRTABLE_API_KEY = process.env.AIRTABLE_API_KEY;
  const AIRTABLE_BASE_ID = process.env.AIRTABLE_BASE_ID;
  const AIRTABLE_SESSIONS_TABLE = process.env.AIRTABLE_SESSIONS_TABLE || "Sessions";
  const AIRTABLE_SESSION_ID = process.env.AIRTABLE_SESSION_ID;

  const jsonResponse = (statusCode, body) => ({
    statusCode,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "public, max-age=60",
    },
    body: JSON.stringify(body),
  });

  // Cas 1 : automatisation pas encore configuree (variables manquantes)
  if (!AIRTABLE_API_KEY || !AIRTABLE_BASE_ID || !AIRTABLE_SESSION_ID) {
    console.error("[tep-seats] Variables d'environnement manquantes", {
      hasApiKey: !!AIRTABLE_API_KEY,
      hasBaseId: !!AIRTABLE_BASE_ID,
      hasSessionId: !!AIRTABLE_SESSION_ID,
    });
    return jsonResponse(503, { error: "not_configured" });
  }

  const url =
    `https://api.airtable.com/v0/${AIRTABLE_BASE_ID}/${encodeURIComponent(AIRTABLE_SESSIONS_TABLE)}` +
    `?filterByFormula=%7BIdentifiant%20session%7D%3D%22${encodeURIComponent(AIRTABLE_SESSION_ID)}%22`;

  let resp;
  try {
    // Delai de securite : n'attend jamais indefiniment une reponse d'Airtable
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);
    resp = await fetch(url, {
      headers: { Authorization: `Bearer ${AIRTABLE_API_KEY}` },
      signal: controller.signal,
    });
    clearTimeout(timeout);
  } catch (networkErr) {
    // Cas 2 : probleme reseau (Airtable injoignable, timeout)
    console.error("[tep-seats] Erreur reseau vers Airtable", networkErr.message);
    return jsonResponse(502, { error: "network_error" });
  }

  if (!resp.ok) {
    // Cas 3 : Airtable repond mais en erreur (cle invalide, base introuvable, quota, etc.)
    const bodyText = await resp.text().catch(() => "");
    console.error("[tep-seats] Erreur Airtable", resp.status, bodyText);
    return jsonResponse(502, { error: "airtable_error", status: resp.status });
  }

  let data;
  try {
    data = await resp.json();
  } catch (parseErr) {
    console.error("[tep-seats] Reponse Airtable illisible", parseErr.message);
    return jsonResponse(502, { error: "invalid_response" });
  }

  if (!data.records || data.records.length === 0) {
    // Cas 4 : la session demandee n'existe pas (mauvais AIRTABLE_SESSION_ID, session supprimee)
    console.error("[tep-seats] Session introuvable pour l'identifiant", AIRTABLE_SESSION_ID);
    return jsonResponse(404, { error: "session_not_found" });
  }

  const fields = data.records[0].fields;
  const total = typeof fields["Places max"] === "number" ? fields["Places max"] : 50;
  // Securite supplementaire cote fonction : jamais de nombre negatif, meme si la formule
  // Airtable venait a etre modifiee par erreur un jour (defense en profondeur).
  const rawRemaining = typeof fields["Places restantes"] === "number" ? fields["Places restantes"] : 0;
  const remaining = Math.max(0, rawRemaining);
  const full = remaining <= 0;

  return jsonResponse(200, { remaining, total, full });
};
