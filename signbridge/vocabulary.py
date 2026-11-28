"""
Vocabulary registry: which signs SignBridge knows, per sign language.

One YAML file per language in vocabulary/ (nsl.yaml, asl.yaml, ...).
This replaces the July vocabulary.json and is the single source of truth
for both directions:
  * Sign -> Speech: the model's output classes are these glosses.
  * Speech -> Sign: spoken words map to glosses through each entry's
    `english` list, and each gloss points to its sign asset (clip or
    avatar animation).

Adding a sign = adding an entry here. Contributors can propose new signs
by pull request; an NSL entry stays `verified: false` until a Deaf signer
or certified interpreter confirms the sign is correct.
"""

from dataclasses import dataclass, field
from pathlib import Path

import yaml

KINDS = ("letter", "number", "word", "phrase", "control")  # control = app gesture (e.g. space), not a sign
MOTION = ("static", "dynamic")


@dataclass
class Entry:
    gloss: str
    kind: str
    motion: str
    english: list
    category: str = "general"
    verified: bool = False
    asset: str = ""          # path/URL of the clip or animation for Speech->Sign
    notes: str = ""


@dataclass
class LanguageVocabulary:
    language: str
    name: str
    entries: dict = field(default_factory=dict)


class Vocabulary:
    def __init__(self, languages):
        self.languages = languages   # {code: LanguageVocabulary}

    @classmethod
    def load(cls, directory):
        langs = {}
        for path in sorted(Path(directory).glob("*.yaml")):
            raw = yaml.safe_load(path.read_text(encoding="utf-8"))
            lv = LanguageVocabulary(raw["language"], raw["name"])
            for item in raw.get("entries", []):
                e = Entry(**item)
                if e.kind not in KINDS:
                    raise ValueError(f"{path.name}: {e.gloss} has unknown kind '{e.kind}'")
                if e.motion not in MOTION:
                    raise ValueError(f"{path.name}: {e.gloss} has unknown motion '{e.motion}'")
                if e.gloss in lv.entries:
                    raise ValueError(f"{path.name}: duplicate gloss {e.gloss}")
                lv.entries[e.gloss] = e
            langs[lv.language] = lv
        return cls(langs)

    def has(self, language, gloss):
        return language in self.languages and gloss in self.languages[language].entries

    def glosses(self, language):
        return sorted(self.languages[language].entries)

    def english_index(self, language):
        """Spoken word/phrase -> gloss, for the Speech->Sign direction."""
        index = {}
        for e in self.languages[language].entries.values():
            for phrase in e.english:
                index[phrase.lower()] = e.gloss
        return index

    def text_to_glosses(self, language, text):
        """Greedy longest-phrase match: 'thank you doctor' ->
        (['THANK_YOU', 'DOCTOR'], []). Unknown words are returned separately
        so the app can fingerspell them or tell the user."""
        index = self.english_index(language)
        longest = max((len(p.split()) for p in index), default=1)
        words = [w.strip(".,!?;:").lower() for w in text.split()]
        words = [w for w in words if w]
        glosses, unknown, i = [], [], 0
        while i < len(words):
            for n in range(min(longest, len(words) - i), 0, -1):
                phrase = " ".join(words[i:i + n])
                if phrase in index:
                    glosses.append(index[phrase])
                    i += n
                    break
            else:
                unknown.append(words[i])
                i += 1
        return glosses, unknown

    def plan_signs(self, language, text):
        """What Speech->Sign should show, in order. Known words become their
        sign; unknown words (names, new terms) are fingerspelled letter by
        letter, which is what a human interpreter does.

        Returns a list like
            [{"type": "sign", "gloss": "HELLO", "word": "hello"},
             {"type": "fingerspell", "word": "ada",
              "glosses": ["LETTER_A", "LETTER_D", "LETTER_A"]}]
        """
        index = self.english_index(language)
        longest = max((len(p.split()) for p in index), default=1)
        words = [w.strip(".,!?;:").lower() for w in text.split()]
        words = [w for w in words if w]
        plan, i = [], 0
        while i < len(words):
            for n in range(min(longest, len(words) - i), 0, -1):
                phrase = " ".join(words[i:i + n])
                if phrase in index:
                    plan.append({"type": "sign", "gloss": index[phrase], "word": phrase})
                    i += n
                    break
            else:
                letters = [f"LETTER_{c.upper()}" for c in words[i] if c.isalpha()]
                letters = [g for g in letters if self.has(language, g)]
                if letters:
                    plan.append({"type": "fingerspell", "word": words[i], "glosses": letters})
                i += 1
        return plan
