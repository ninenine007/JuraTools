"""Spelling put right in the current forms' fixed wording, on the user's instruction
(30 December 2026). The precedents themselves keep the slips, so a rebuild from
them must pass through here. The 2024 form ("legacy") is left as it was printed.
"""
import json

FIXES = {
    'th': [('อื่นใดร้องข้อ', 'อื่นใดร้องขอ')],
    'thEn': [('พนักงานเจ้าหนาที่', 'พนักงานเจ้าหน้าที่'), ('อื่นใดร้องข้อ', 'อื่นใดร้องขอ')],
}

def apply(forms):
    """forms: {"th": {"frags": …}, "thEn": …} — corrected in place; safe to run twice."""
    for form, fixes in FIXES.items():
        s = json.dumps(forms[form]['frags'], ensure_ascii=False)
        for wrong, right in fixes:
            if s.count(wrong) > 1 or (wrong not in s and right not in s):
                raise SystemExit('%s: cannot place the correction %r' % (form, right))
            s = s.replace(wrong, right)
        forms[form]['frags'] = json.loads(s)
    return forms
