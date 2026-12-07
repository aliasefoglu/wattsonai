import re

from energenius.ai.smalltalk import classify, reply


def test_pure_social_messages_are_recognised():
    assert classify("Salam") == {"greet"}
    assert classify("Necəsən?") == {"how"}
    assert classify("Təşəkkür edirəm") == {"thanks"}
    assert classify("salam, necesen") == {"greet", "how"}


def test_messages_with_a_request_go_to_the_model():
    for q in ["Salam, dekabrda israf nə qədər?", "3 dekabrda nə qədər enerji işlənib?", "Necə qənaət edim?",
              "Salam! Proqnoz nədir?", "təşəkkürlər, bəs avqustda?"]:
        assert classify(q) is None, q


def test_replies_contain_no_building_figures():
    assert reply({"greet"}) == "Salam! Necəsiniz? Sizə necə kömək edə bilərəm?"
    for acts in ({"greet"}, {"how"}, {"thanks"}, {"bye"}, {"greet", "how"}, {"ok"}):
        for t in range(4):
            assert not re.search(r"\d", reply(acts, t))
