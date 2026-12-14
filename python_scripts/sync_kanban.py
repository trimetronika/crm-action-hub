import os
import re
import sys
import json
import datetime
import argparse
import requests
from bs4 import BeautifulSoup

BASE_URL = "https://apps.absenku.com"
USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
)

RELATIVE_TIME_RE = re.compile(
    r"(\d+\s+(?:detik|menit|jam|hari|minggu|bulan|tahun)\s+yang\s+lalu|baru\s+saja|kemarin)",
    re.IGNORECASE,
)
CURRENCY_RE = re.compile(r"Rp\.?\s*[\d\.,]+", re.IGNORECASE)
PHONE_RE = re.compile(r"^(?:\+?\d[\d\s\-\(\)]{6,20})$")


class SessionExpiredError(Exception):
    pass


def normalize_stage_name(raw_name: str) -> str:
    """Clean stage header text such as 'PO (3)' or 'Hot Prospect 5' -> 'PO', 'Hot Prospect'."""
    text = re.sub(r"\s+", " ", (raw_name or "")).strip()
    # Strip trailing count in parentheses e.g. "Leads (42)" or "PO (2)"
    text = re.sub(r"\s*\(\d+\)\s*$", "", text).strip()
    # Strip standalone trailing badge number e.g. "PO 2"
    text = re.sub(r"\s+\d+\s*$", "", text).strip()

    lower = text.lower()
    if lower in ("lead", "leads"):
        return "Leads"
    if lower in ("prospect", "prospek"):
        return "Prospect"
    if lower in ("hot prospect", "hot prospek"):
        return "Hot Prospect"
    if lower in ("po", "deal", "po / deal", "purchase order"):
        return "PO"
    if lower in ("failed", "fail", "lost", "batal", "gagal"):
        return "Failed"
    return text


def extract_icon_value(icon_el) -> str:
    """Extract text associated with an icon element in either <td><tr> or inline <div>/<p>/<span> layouts."""
    if not icon_el:
        return ""

    # Strategy 1: Table layout <tr><td><i ...></i></td><td>VALUE</td></tr>
    td_parent = icon_el.find_parent("td")
    if td_parent:
        next_td = td_parent.find_next_sibling("td")
        if next_td:
            val = next_td.get_text(" ", strip=True)
            if val:
                return val
        # Sometimes icon and text are inside the same <td>
        same_td_val = td_parent.get_text(" ", strip=True)
        if same_td_val:
            return same_td_val

    # Strategy 2: Sibling element right after the icon (e.g., <i></i><span>VALUE</span>)
    next_sib = icon_el.find_next_sibling()
    if next_sib:
        val = next_sib.get_text(" ", strip=True)
        if val:
            return val

    # Strategy 3: Parent element contains both icon and text (e.g., <p><i class="..."></i> VALUE</p>)
    # or icon is wrapped inside a circle/badge div and value is its parent's next sibling:
    # <div class="d-flex align-items-center">
    #   <div class="... rounded-circle mr-1"><i class="fa fa-id-card"></i></div>
    #   <span class="text-dark text-truncate">VALUE</span>
    # </div>
    parent = icon_el.parent
    if parent:
        val = parent.get_text(" ", strip=True)
        if val:
            return val
        parent_next_sib = parent.find_next_sibling()
        if parent_next_sib:
            val = parent_next_sib.get_text(" ", strip=True)
            if val:
                return val
        grandparent = parent.parent
        if grandparent:
            val = grandparent.get_text(" ", strip=True)
            if val:
                return val

    return ""


def parse_card(card, stage_name: str, periode: str) -> dict:
    # 1. Lead ID (stable Absenku card ID)
    lead_id = ""
    id_holder = (
        card.find("div", class_="dropdown-menu", attrs={"data-id": True})
        or card.find(attrs={"data-id": True})
    )
    if id_holder and id_holder.get("data-id"):
        lead_id = str(id_holder.get("data-id")).strip()
    elif card.get("data-id"):
        lead_id = str(card.get("data-id")).strip()

    # 2. Company Name
    name_tag = (
        card.find("h6", class_=lambda c: c and ("js-menu__open" in c or "font-weight-bold" in c))
        or card.find("h6")
        or card.find("h5")
    )
    name = name_tag.get_text(" ", strip=True) if name_tag else ""

    pic = ""
    phone = ""
    deal = ""
    layanan = ""
    update_terakhir = ""

    # 3. Strategy A: Scan all icon tags inside the card (works for <table>, <div>, <p>, <li>, <span>)
    for icon in card.find_all("i"):
        classes = " ".join(icon.get("class") or []).lower()
        if not classes:
            continue

        if not pic and any(k in classes for k in ("fa-id-card", "fa-user", "la-user", "ft-user")):
            pic = extract_icon_value(icon)
        elif not phone and any(k in classes for k in ("fa-phone", "fa-whatsapp", "fa-mobile", "la-phone", "ft-phone")):
            phone = extract_icon_value(icon)
        elif not deal and any(k in classes for k in ("fa-money", "fa-dollar", "fa-usd", "fa-coins", "la-money", "ft-dollar")):
            deal = extract_icon_value(icon)
        elif not layanan and any(k in classes for k in ("fa-tags", "fa-tag", "fa-briefcase", "fa-cube", "fa-database", "la-tag")):
            layanan = extract_icon_value(icon)
        elif not update_terakhir and any(k in classes for k in ("fa-calendar", "fa-clock", "fa-history", "la-clock", "ft-clock")):
            update_terakhir = extract_icon_value(icon)

    # 4. Strategy B: Scan <table> rows even if icons use non-standard classes or text labels
    for table in card.find_all("table"):
        for tr in table.find_all("tr"):
            tds = tr.find_all("td")
            if len(tds) < 2:
                continue
            val = tds[-1].get_text(" ", strip=True)
            if not val:
                continue
            if not update_terakhir and RELATIVE_TIME_RE.search(val):
                update_terakhir = RELATIVE_TIME_RE.search(val).group(0).strip()
            elif not deal and CURRENCY_RE.search(val):
                deal = val
            elif not phone and PHONE_RE.match(val):
                phone = val

    # 5. Strategy C: Bootstrap muted spans/smalls (production apps.absenku.com card layout)
    if not pic or not phone:
        muted_spans = [
            el.get_text(" ", strip=True)
            for el in card.find_all(["span", "p"], class_=lambda c: c and "text-muted" in c)
        ]
        muted_spans = [t for t in muted_spans if t and t != name]
        for txt in muted_spans:
            if RELATIVE_TIME_RE.search(txt):
                if not update_terakhir:
                    update_terakhir = RELATIVE_TIME_RE.search(txt).group(0).strip()
                continue
            if CURRENCY_RE.search(txt):
                if not deal:
                    deal = CURRENCY_RE.search(txt).group(0).strip()
                continue
            if not phone and PHONE_RE.match(txt):
                phone = txt
                continue
            if not pic:
                pic = txt

    if not update_terakhir:
        small_el = card.find("small", class_=lambda c: c and "text-muted" in c) or card.find("small")
        if small_el:
            update_terakhir = small_el.get_text(" ", strip=True)

    # 6. Strategy D: Full-card regex fallback for currency & relative timestamp
    full_text = card.get_text(" ", strip=True)
    if not update_terakhir:
        m_time = RELATIVE_TIME_RE.search(full_text)
        if m_time:
            update_terakhir = m_time.group(0).strip()
    if not deal:
        m_deal = CURRENCY_RE.search(full_text)
        if m_deal:
            deal = m_deal.group(0).strip()

    return {
        "Lead ID": lead_id,
        "Nama Perusahaan": name,
        "PIC": pic,
        "Telepon": phone,
        "Layanan": layanan,
        "Nilai Deal": deal,
        "Tahapan": stage_name,
        "Bulan": periode,
        "Update Terakhir": update_terakhir,
    }


def parse_kanban_html(html: str, periode: str) -> list:
    soup = BeautifulSoup(html, "html.parser")
    results = []
    seen_card_elements = set()

    # Primary strategy: Kanban columns are <div class="card ..."> containing <div class="card-header">
    column_pairs = []
    for col in soup.find_all("div", class_="card"):
        header = col.find("div", class_="card-header")
        if not header:
            continue
        # Skip nested shadow-cards that happen to have class="card"
        col_classes = col.get("class") or []
        if "shadow-card" in col_classes:
            continue
        cards = col.find_all("div", class_=lambda c: c and "shadow-card" in c)
        if not cards:
            continue
        stage_name = normalize_stage_name(header.get_text(" ", strip=True))
        if stage_name:
            column_pairs.append((stage_name, cards))

    # Fallback strategy: Legacy header span with inline white color
    if not column_pairs:
        spans = [
            span
            for span in soup.find_all("span")
            if span.get("style") and re.search(r"color\s*:\s*#fff(?:fff)?", span.get("style"), re.IGNORECASE)
        ]
        for span in spans:
            stage_name = normalize_stage_name(span.get_text(" ", strip=True))
            container = span.find_parent("div", class_="card") or span.find_parent("li")
            if not container and span.parent and span.parent.parent:
                container = span.parent.parent.parent
            if not container:
                continue
            cards = container.find_all("div", class_=lambda c: c and "shadow-card" in c)
            if cards:
                column_pairs.append((stage_name, cards))

    for stage_name, cards in column_pairs:
        for card in cards:
            card_mem_id = id(card)
            if card_mem_id in seen_card_elements:
                continue
            seen_card_elements.add(card_mem_id)
            try:
                parsed = parse_card(card, stage_name, periode)
                if parsed["Nama Perusahaan"]:
                    results.append(parsed)
            except Exception as e:
                print(f"[SYNC_KANBAN] Card parse warning ({periode}/{stage_name}): {e}", file=sys.stderr)

    # Safe diagnostic if cards were found but all details came back empty
    if results and all(not r["PIC"] and not r["Telepon"] for r in results):
        first_card = soup.find("div", class_=lambda c: c and "shadow-card" in c)
        if first_card:
            tag_summary = [
                f"<{el.name} class='{' '.join(el.get('class') or [])}'>"
                for el in first_card.find_all(True)[:25]
            ]
            print(
                f"[SYNC_KANBAN] Diagnostic ({periode}): {len(results)} cards parsed with empty PIC/Telepon. "
                f"First card tag skeleton: {' '.join(tag_summary)}",
                file=sys.stderr,
            )

    return results


class AbsenkuKanbanClient:
    def __init__(self, cookie_header: str):
        self.session = requests.Session()
        self.session.headers.update({
            "User-Agent": USER_AGENT,
            "Cookie": cookie_header,
            "Referer": f"{BASE_URL}/web/sales-activity",
            "X-Requested-With": "XMLHttpRequest",
            "Accept": "text/html, */*; q=0.01",
        })

    def fetch_kanban_data(self, start_month=None, end_month=None):
        now = datetime.datetime.now()

        start = start_month if start_month else now.strftime("%Y-%m")
        end = end_month if end_month else now.strftime("%Y-%m")

        start_date = datetime.datetime.strptime(start, "%Y-%m")
        end_date = datetime.datetime.strptime(end, "%Y-%m")

        periods = []
        curr = start_date
        while curr <= end_date:
            periods.append(curr.strftime("%Y-%m"))
            if curr.month == 12:
                curr = curr.replace(year=curr.year + 1, month=1)
            else:
                curr = curr.replace(month=curr.month + 1)

        all_data = []
        for periode in periods:
            url = f"{BASE_URL}/web/sales-activity/kanban-board/data/{periode}/all/all/all"
            resp = self.session.get(url, timeout=20, allow_redirects=True)

            if "/web/login" in resp.url or 'class="formlogin"' in resp.text:
                raise SessionExpiredError(
                    "Sesi portal Absenku sudah habis. Silakan logout dan login ulang."
                )

            period_rows = parse_kanban_html(resp.text, periode)
            all_data.extend(period_rows)

        return all_data


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--start", required=False)
    parser.add_argument("--end", required=False)
    args = parser.parse_args()

    cookie_header = os.environ.get("ABSENKU_COOKIE", "").strip()
    if not cookie_header:
        print(json.dumps({
            "success": False,
            "code": "SESSION_EXPIRED",
            "error": "Cookie sesi Absenku tidak ditemukan. Silakan login ulang."
        }))
        sys.exit(0)

    try:
        client = AbsenkuKanbanClient(cookie_header)
        data = client.fetch_kanban_data(args.start, args.end)
        print(json.dumps({"success": True, "data": data}))
    except SessionExpiredError as e:
        print(json.dumps({"success": False, "code": "SESSION_EXPIRED", "error": str(e)}))
    except Exception as e:
        print(json.dumps({"success": False, "error": str(e)}))
