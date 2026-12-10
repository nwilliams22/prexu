"""Seed cast, studio, genres and summaries onto the QA server's TV fixtures.

The Prexu QA Test Server's shows carry no cast, so season-page cast work
(BAD-711) has nothing real to render. This writes test-only metadata through
the Plex edit API and locks it, so a library refresh does not wipe it:

* "Prexu QA Seasons" (ratingKey 17, three seasons) becomes an anthology: each
  season has its own people, one actor appears in seasons 1 and 3, and one
  person has no photo (the initials case).
* "Prexu QA Show" (ratingKey 4, one season) gets a full single-season show
  page: summary, genres, studio, content rating and a five-person cast.

Plex trims each episode's Role list to bare names in /children, exactly like
a real library, so the season page sees the same data shape as production.

Usage:  PREXU_QA_PLEX_AUTH=... python3 -I scripts/qa/seed-cast-fixture.py
Only ever point this at the QA server. Tokens are sent in headers and never
printed.
"""
import json
import os
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET

CLIENT = "prexu-cast-fixture"
SERVER_NAME = "Prexu QA Test Server"


def photo(n: int) -> str:
    return f"https://picsum.photos/id/{n}/300/300"


# name -> (character, photo or None)
PEOPLE = {
    "Ada Fixture": ("Inspector Hale", photo(1005)),
    "Ben Fixture": ("Doctor Marsh", photo(1011)),
    "Cara Fixture": ("Wren Hale", photo(1012)),
    "Dev Fixture": ("Captain Oduya", photo(1027)),
    "Eli Fixture": ("The Archivist", photo(64)),
    "Fay Fixture": ("Mayor Quill", photo(91)),
    "Gus Fixture": ("Night Porter", None),
    "Hana Fixture": ("Signal Keeper", photo(177)),
    "Ivo Fixture": ("Ferryman", photo(338)),
    "June Fixture": ("Lighthouse Clerk", photo(342)),
    "Kit Fixture": ("Radio Voice", photo(399)),
}

# Anthology: season index -> cast of every episode in that season, in billing order.
SEASONS_CAST = {
    1: ["Ada Fixture", "Ben Fixture", "Cara Fixture"],
    2: ["Dev Fixture", "Eli Fixture"],
    3: ["Fay Fixture", "Ada Fixture", "Gus Fixture"],
}
SINGLE_CAST = ["Hana Fixture", "Ivo Fixture", "June Fixture", "Kit Fixture", "Gus Fixture"]


def request(url, token, method="GET", accept_json=True):
    headers = {"X-Plex-Token": token, "X-Plex-Client-Identifier": CLIENT}
    if accept_json:
        headers["Accept"] = "application/json"
    return urllib.request.urlopen(urllib.request.Request(url, headers=headers, method=method), timeout=60)


def connect():
    with request("https://plex.tv/api/resources?includeHttps=1", os.environ["PREXU_QA_PLEX_AUTH"], accept_json=False) as r:
        resources = ET.fromstring(r.read())
    server = next(d for d in resources if d.get("name") == SERVER_NAME and d.get("provides") == "server")
    token = server.get("accessToken")
    for conn in sorted(server.findall("Connection"), key=lambda c: c.get("local") == "1"):
        try:
            with request(conn.get("uri") + "/identity", token):
                return conn.get("uri"), token
        except Exception:
            continue
    raise RuntimeError("QA server unreachable")


def main():
    base, token = connect()

    def get(path):
        with request(base + path, token) as r:
            return json.loads(r.read())["MediaContainer"].get("Metadata", [])

    def edit(rating_key, type_id, fields):
        query = urllib.parse.urlencode({"type": type_id, "id": rating_key, **fields})
        with request(f"{base}/library/metadata/{rating_key}?{query}", token, method="PUT"):
            pass

    def cast_fields(names):
        fields = {"actor.locked": 1}
        for i, name in enumerate(names):
            character, thumb = PEOPLE[name]
            fields[f"actor[{i}].tag.tag"] = name
            fields[f"actor[{i}].tagging.text"] = character
            if thumb:
                fields[f"actor[{i}].tag.thumb"] = thumb
        return fields

    def expect_title(rating_key, title):
        meta = get(f"/library/metadata/{rating_key}")
        if not meta or meta[0].get("title") != title:
            raise RuntimeError(f"fixture identity mismatch for ratingKey {rating_key}")

    # ── Anthology: Prexu QA Seasons ──
    expect_title("17", "Prexu QA Seasons")
    show_cast = list(dict.fromkeys(n for idx in sorted(SEASONS_CAST) for n in SEASONS_CAST[idx]))
    edit("17", 2, {
        **cast_fields(show_cast),
        "studio.value": "Prexu QA Studio", "studio.locked": 1,
        "contentRating.value": "TV-14", "contentRating.locked": 1,
        "genre[0].tag.tag": "Mystery", "genre[1].tag.tag": "Anthology", "genre.locked": 1,
    })
    for season in get("/library/metadata/17/children"):
        names = SEASONS_CAST.get(season.get("index"))
        if not names:
            continue
        for ep in get(f"/library/metadata/{season['ratingKey']}/children"):
            edit(ep["ratingKey"], 4, cast_fields(names))
        print(f"anthology season {season['index']}: {len(names)} people")

    # ── Single season: Prexu QA Show ──
    expect_title("4", "Prexu QA Show")
    edit("4", 2, {
        **cast_fields(SINGLE_CAST),
        "studio.value": "Prexu QA Studio", "studio.locked": 1,
        "contentRating.value": "TV-PG", "contentRating.locked": 1,
        "summary.value": "A lighthouse town keeps a radio signal alive through one long winter. "
                         "Test fixture for single-season show information on the season page.",
        "summary.locked": 1,
        "year.value": 2021, "year.locked": 1,
        "originallyAvailableAt.value": "2021-03-04", "originallyAvailableAt.locked": 1,
        "genre[0].tag.tag": "Drama", "genre[1].tag.tag": "Mystery", "genre.locked": 1,
    })
    for season in get("/library/metadata/4/children"):
        for ep in get(f"/library/metadata/{season['ratingKey']}/children"):
            edit(ep["ratingKey"], 4, cast_fields(SINGLE_CAST))
    print(f"single-season show: {len(SINGLE_CAST)} people")


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        # Requests carry credentials; never print a URL or response body.
        raise SystemExit("cast fixture seeding failed: " + type(error).__name__ + ": " + str(error).split("?")[0]) from None
