"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { render } = require("../../frontend/js/chat-formatting.js");
const { renderer, excerpt, queryAt } = require("../../frontend/js/mentions.js");

const people = [{ id: 17, username: "Trip", discriminator: "0003", display_name: 'A" <b>name</b>' }];
const escape = text => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
const create = (userId = 17) => renderer(people, userId, escape, render);

test("only a resolved ping for this viewer marks the message, including formatted captions", () => {
    const mine = create();
    assert.match(mine.render("**Hello <@17>**"), /<strong>Hello <button .*data-mention="ping".*>@Trip<\/button><\/strong>/);
    assert.equal(mine.pinged, true);
    const other = create(54);
    assert.match(other.render("<@17>"), />@Trip<\/button>/);
    assert.equal(other.pinged, false);
    const silent = create();
    const html = silent.render("<!@17>");
    assert.match(html, /data-mention="silent"/);
    assert.doesNotMatch(html, /<b>/);
    assert.equal(silent.pinged, false);
    assert.equal(excerpt("<!@17> <@17> <@18>", people), "@Trip @Trip <@18>");
});

test("unknown people, invalid IDs and inline code remain literal without a ping", () => {
    const item = create();
    assert.equal(item.render("`<@17>` <@18> <@0> <!@017>"), "<code>&lt;@17&gt;</code> &lt;@18&gt; &lt;@0&gt; &lt;!@017&gt;");
    assert.equal(item.pinged, false);
});

test("suggestions accept both mention modes, skip email addresses and code and stop on completion", () => {
    const lookup = value => queryAt(value, value.length);
    assert.deepEqual(lookup("Hi @Tr"), { start: 3, silent: false, term: "Tr" });
    assert.deepEqual(lookup("!@Trip"), { start: 0, silent: true, term: "Trip" });
    assert.deepEqual(lookup("Hi <!@17"), { start: 3, silent: true, term: "17" });
    for (const raw of ["<@17>", "name@example", "`@Trip", "``hello @Tri", "x @Trip "]) assert.equal(lookup(raw), null);
});
