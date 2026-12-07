"""Instant replies for messages that are *only* social (greeting, how-are-you, thanks, farewell).

On this CPU-only machine the local model needs 30-60 s before its first token; for "Salam" that is an unnatural
pause. A message is answered here only when the whole message is social — anything that also asks something
("Salam, dekabrda israf nə qədər?") goes to the model as usual. Replies never contain building data.
"""
from __future__ import annotations

import re

from ..ingest import norm

_GREET = r"(salam(\s+aleykum)?|salamlar|sabahiniz xeyir|sabahin xeyir|axsaminiz xeyir|axsamin xeyir|gunortaniz xeyir|hey|hello|hi|selam|merhaba|xos gordu[kc])"
_HOW = r"(necesen|necesiz|necesiniz|nece(siz)?sen|ne var ne yox|isler necedir|keyfin necedir|halin necedir|how are you)"
_THANKS = r"(tesekkur(ler)?( edirem| edirik)?|cox sag ol(un)?|sag ol(un)?|minnetdaram|thanks|thank you|eh?la,? tesekkurler)"
_BYE = r"(sag ol(un)?,? (gorusenedek|helelik)|gorusenedek|helelik|xudahafiz|bye|goodbye)"
_OK = r"(ok(ey)?|yaxsi|aydindir|anladim|super|ela|bele)"

_FILL = r"(\s|,|\.|!|\?|\)|\(|:|;|-|…)*"
_PARTS = {"greet": _GREET, "how": _HOW, "thanks": _THANKS, "bye": _BYE, "ok": _OK}


def classify(message: str) -> set[str] | None:
    """The set of social acts in the message, or None if the message contains anything else."""
    q = norm(message)
    q = re.sub(r"[\U0001F000-\U0001FAFF☀-➿]", " ", q).strip()
    if not q or len(q) > 80:
        return None
    acts: set[str] = set()
    rest = q
    while rest:
        rest = re.sub("^" + _FILL, "", rest)
        if not rest:
            break
        for name, rx in _PARTS.items():
            m = re.match(rf"{rx}\b", rest)
            if m:
                acts.add(name)
                rest = rest[m.end():]
                break
        else:
            # optional address words ("dostum", "qenaetci", "bot") are fine; anything else is a real request
            m = re.match(r"(dostum|qenaetci|bot|men de|sen de|siz de|cox|her sey|hersey|yaxsiyam|ela|super)\b", rest)
            if not m:
                return None
            rest = rest[m.end():]
    return acts or None


def reply(acts: set[str], turn: int = 0) -> str:
    """Short natural reply; varied by turn so repeated greetings do not sound canned."""
    pick = lambda opts: opts[turn % len(opts)]  # noqa: E731
    if "bye" in acts:
        return pick(["Sağ olun, uğurlar! İstənilən vaxt yenə yazın.", "Görüşənədək! Sualınız olsa, buradayam."])
    if "thanks" in acts:
        return pick(["Dəyməz! Başqa sualınız olsa, yazın.", "Buyurun, məmnuniyyətlə!", "Rica edirəm. Hər vaxt kömək etməyə hazıram."])
    if "how" in acts and "greet" in acts:
        return pick(["Salam! Yaxşıyam, sağ olun. Siz necəsiniz?", "Salam! Hər şey qaydasındadır, təşəkkür edirəm. Sizdə nə var, nə yox?"])
    if "how" in acts:
        return pick(["Yaxşıyam, sağ olun! Siz necəsiniz?", "Hər şey qaydasındadır, təşəkkür edirəm. Bəs siz necəsiniz?"])
    if "greet" in acts:
        return pick(["Salam! Necəsiniz? Sizə necə kömək edə bilərəm?", "Salam! Nə ilə kömək edə bilərəm?", "Salam, xoş gördük! Nə barədə danışaq?"])
    return pick(["Yaxşı. Başqa nə ilə kömək edə bilərəm?", "Aydındır. Sualınız olsa, yazın."])
