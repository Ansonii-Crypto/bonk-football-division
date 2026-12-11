'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { formatSelection, render } = require('../../frontend/js/chat-formatting.js');

const html = (text) => render(text, (value) =>
    value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;'));

test('formatting leaves the caret between markers and keeps selected text editable', () => {
    assert.deepEqual(formatSelection('Hi ', 3, 3, 'bold'), {
        replacement: '****', selectionStart: 5, selectionEnd: 5
    });
    assert.deepEqual(formatSelection('Hi there friend', 2, 9, 'italic'), {
        replacement: ' *there* ', selectionStart: 4, selectionEnd: 9
    });
});

test('messages render inline formatting while escaping text and preserving literal syntax', () => {
    assert.equal(
        html('**<img src=x>** *italics* ~~old~~ `**plain code**`'),
        '<strong>&lt;img src=x&gt;</strong> <em>italics</em> <s>old</s> <code>**plain code**</code>'
    );
    assert.equal(html('***both***'), '<strong><em>both</em></strong>');
    assert.equal(html('file_name_here 2 * 3 \\* literal **unfinished'), 'file_name_here 2 * 3 * literal **unfinished');
});

test('inline code surrounds a selection with a longer delimiter if it contains backticks', () => {
    const source = '`quoted`';
    const edit = formatSelection(source, 0, source.length, 'code');
    assert.equal(html(edit.replacement), '<code>`quoted`</code>');
    assert.equal(edit.replacement.slice(edit.selectionStart, edit.selectionEnd), source);
});
