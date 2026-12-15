(() => {
    "use strict";

    const token = /<(!?)@([1-9]\d{0,15})>/g;
    const colour = /^#[0-9a-f]{6}$/i;
    const label = (person) => "@" + person.username;

    function renderer(people, ownId, escape, format = window.omexiChatFormatting.render) {
        const known = people?.length && new Map(people.map((person) => [String(person.id), person]));
        let pinged = false;
        function plain(text) {
            let result = "", offset = 0;
            for (const match of text.matchAll(token)) {
                const [, silent, id] = match;
                const person = known.get(id);
                if (!person) continue;
                const mine = !silent && id === String(ownId);
                if (mine) pinged = true;
                const handle = person.username + "#" + person.discriminator;
                const title = handle + (silent ? " · Silent mention" : mine ? " · Mentioned you" : " · Mention");
                result += escape(text.slice(offset, match.index)) +
                    '<button type="button" class="mention-token' + (mine ? " is-for-me" : "") +
                    '" data-omexi-person data-mention="' + (silent ? "silent" : "ping") +
                    '" data-profile-id="' + id + '" data-profile-username="' + escape(person.username) +
                    '" data-profile-name="' + escape(person.display_name || person.username) +
                    '" data-profile-discriminator="' + escape(person.discriminator) +
                    '" title="' + escape(title) + '">' + escape(label(person)) + '</button>';
                offset = match.index + match[0].length;
            }
            return result + escape(text.slice(offset));
        }
        return {
            render: (text) => format(text, escape, known ? plain : escape),
            get pinged() { return pinged; }
        };
    }

    function excerpt(text, people) {
        if (!people?.length || !text) return text;
        return text.replace(token, (literal, silent, id) => {
            const person = people.find((entry) => String(entry.id) === id);
            return person ? label(person) : literal;
        });
    }

    function queryAt(text, end) {
        const before = text.slice(0, end);
        const match = /(?:^|[\s([{,])((?:<)?(!?)@([\p{L}\p{M}\p{N}_.#-]{0,64}))$/u.exec(before);
        if (!match) return null;
        // Don't suggest people while typing a backtick-delimited code span.
        let delimiter = 0;
        for (const run of before.matchAll(/\\.|`+/g)) {
            if (run[0][0] === "\\") continue;
            if (!delimiter) delimiter = run[0].length;
            else if (run[0].length === delimiter) delimiter = 0;
        }
        return delimiter ? null : { start: end - match[1].length, silent: Boolean(match[2]), term: match[3] };
    }

    function mountSettings(thread) {
        const settings = document.querySelector("[data-mention-settings]");
        const toggle = settings.querySelector("[role=switch]");
        const picker = settings.querySelector("[data-mention-colour]");
        const hex = settings.querySelector("[data-mention-hex]");
        const example = settings.querySelector("[data-mention-example]");
        let saved;
        let locked = false;

        function paint(target, value) {
            target.toggleAttribute("data-mention-highlight", Boolean(value));
            if (!value) {
                target.style.removeProperty("--mention-fill");
                target.style.removeProperty("--mention-ink");
                return;
            }
            const [r, g, b] = value.slice(1).match(/../g).map((part) => {
                const c = parseInt(part, 16) / 255;
                return c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4;
            });
            target.style.setProperty("--mention-fill", value);
            target.style.setProperty("--mention-ink", r * .2126 + g * .7152 + b * .0722 > .179 ? "#16120f" : "#fff");
        }

        function preview() {
            const valid = colour.test(hex.value);
            if (valid) picker.value = hex.value.toUpperCase();
            picker.style.setProperty("--swatch-colour", picker.value);
            toggle.disabled = locked;
            picker.disabled = hex.disabled = locked || !toggle.checked;
            hex.setAttribute("aria-invalid", String(!valid && toggle.checked));
            paint(example, toggle.checked ? picker.value : null);
        }
        toggle.addEventListener("change", preview);
        hex.addEventListener("input", preview);
        picker.addEventListener("click", () => window.omexiColourPicker.openField(picker));
        picker.addEventListener("input", () => { hex.value = picker.value; preview(); });

        return {
            apply(background) {
                saved = colour.test(background?.base) ? background.base.toUpperCase() : null;
                paint(thread, saved);
            },
            openSettings() {
                toggle.checked = Boolean(saved);
                hex.value = saved || "#FFE0AD";
                preview();
            },
            getChanges() {
                if (toggle.checked && !colour.test(hex.value)) return null;
                const base = toggle.checked ? picker.value : null;
                return saved === base ? {} : { mention_highlight: base && { pattern: "solid", base, accent: base } };
            },
            setLocked(value) { locked = value; preview(); }
        };
    }

    function mount({ api, thread, composer, channel, canPing = () => true }) {
        const popup = document.createElement("div");
        popup.className = "mention-chooser";
        popup.hidden = true;
        popup.innerHTML = '<div class="mention-heading"><strong>Mention</strong>' +
            '<button type="button" data-silent aria-pressed="false">Silent</button></div>' +
            '<div id="mention-options" role="listbox" aria-label="People in this conversation"></div>';
        document.body.append(popup);
        const list = popup.querySelector("[role=listbox]");
        const mode = popup.querySelector("[data-silent]");
        let lookup;
        let timer;
        let active;
        let selected = 0;
        let changingMode = false;

        function close() {
            clearTimeout(timer);
            lookup?.abort();
            lookup = null;
            popup.hidden = true;
            if (!active) return;
            for (const attr of ["aria-activedescendant", "aria-controls", "aria-autocomplete"]) active.field.removeAttribute(attr);
            active = null;
        }

        function position() {
            if (popup.hidden) return;
            if (!active?.field.isConnected || active.channelId !== channel()) return close();
            const rect = active.field.getBoundingClientRect();
            if (!rect.width || rect.bottom < 0 || rect.top > innerHeight) return close();
            const above = rect.top > innerHeight - rect.bottom;
            popup.style.maxHeight = Math.max(84, Math.min(330, (above ? rect.top : innerHeight - rect.bottom) - 16)) + "px";
            popup.style.left = Math.max(8, Math.min(rect.left, innerWidth - popup.offsetWidth - 8)) + "px";
            const y = above ? rect.top - popup.offsetHeight - 8 : rect.bottom + 8;
            popup.style.top = Math.max(8, Math.min(y, innerHeight - popup.offsetHeight - 8)) + "px";
        }

        function select(index) {
            selected = (index + list.children.length) % list.children.length;
            Array.from(list.children).forEach((row, i) => row.setAttribute("aria-selected", String(i === selected)));
            const row = list.children[selected];
            active.field.setAttribute("aria-activedescendant", row.id);
            row.scrollIntoView({ block: "nearest" });
        }

        function insert(id, silent, field = composer, start = field.selectionStart, end = field.selectionEnd) {
            close();
            if (!channel() || field.disabled || !field.isConnected || !/^[1-9]\d*$/.test(id)) return;
            const prefix = start && !/[\s([{]/.test(field.value[start - 1]) ? " " : "";
            const suffix = /[\s)\]},.!?:;]/.test(field.value[end] || "") ? "" : " ";
            const value = prefix + (silent || !canPing() ? "<!@" : "<@") + id + ">" + suffix;
            field.focus({ preventScroll: true });
            field.setRangeText(value, start, end, "end");
            field.dispatchEvent(new Event("input", { bubbles: true }));
        }

        function choose() {
            if (!active || active.channelId !== channel()) return close();
            const { field, start, end, people } = active;
            if (field.selectionEnd !== end || field.selectionStart !== end) return close();
            const replaceEnd = field.value[start] === "<" && field.value[end] === ">" ? end + 1 : end;
            insert(people[selected].id, mode.getAttribute("aria-pressed") === "true", field, start, replaceEnd);
        }

        function show(field, query, end, channelId, people) {
            if (!people.length) return close();
            active = { field, start: query.start, end, channelId, people };
            mode.disabled = !canPing();
            mode.title = mode.disabled ? "Your roles allow silent mentions only" : "Mention without pinging";
            mode.setAttribute("aria-pressed", String(query.silent || mode.disabled));
            list.replaceChildren(...people.map((person, index) => {
                const row = document.createElement("div");
                row.setAttribute("role", "option");
                row.id = "mention-option-" + index;
                const name = document.createElement("strong");
                name.textContent = person.display_name || person.username;
                const handle = document.createElement("span");
                handle.textContent = label(person) + "#" + person.discriminator;
                row.append(name, handle);
                row.addEventListener("click", () => { selected = index; choose(); });
                return row;
            }));
            field.setAttribute("aria-controls", list.id);
            field.setAttribute("aria-autocomplete", "list");
            popup.hidden = false;
            position();
            if (active) select(0);
        }

        document.addEventListener("input", (event) => {
            const field = event.target;
            if (changingMode || (field !== composer && !field.matches?.("textarea[data-edit-textarea]"))) return;
            close();
            const channelId = channel();
            const end = field.selectionEnd;
            if (!channelId || event.isComposing || end !== field.selectionStart) return;
            const query = queryAt(field.value, end);
            if (!query) return;
            const request = lookup = new AbortController();
            timer = setTimeout(async () => {
                try {
                    const { people } = await api.getMentionPeople(channelId, query.term, request.signal);
                    if (request.signal.aborted || document.activeElement !== field || channelId !== channel() ||
                        field.selectionEnd !== end || field.selectionStart !== end) return;
                    show(field, query, end, channelId, people);
                } catch {
                    // Literal mention syntax remains usable if suggestions are unavailable.
                    if (!request.signal.aborted) close();
                }
            }, 125);
        });
        document.addEventListener("keydown", (event) => {
            if (!active || event.isComposing || event.target !== active.field) return;
            const key = event.key;
            if (key === "ArrowDown" || key === "ArrowUp") select(selected + (key === "ArrowUp" ? -1 : 1));
            else if ((key === "Enter" || key === "Tab") && !event.shiftKey) choose();
            else if (key === "Escape") close();
            else {
                if (["ArrowLeft", "ArrowRight", "Home", "End", "Enter", "Tab"].includes(key)) close();
                return;
            }
            event.preventDefault();
            event.stopImmediatePropagation();
        }, true);
        popup.addEventListener("pointerdown", (event) => event.preventDefault());
        mode.addEventListener("click", () => {
            if (!active || active.channelId !== channel()) return close();
            const { field, start, end } = active;
            if (field.selectionStart !== end || field.selectionEnd !== end) return close();
            // Keep the choice in the draft so refining a name preserves Silent.
            const marker = start + (field.value[start] === "<" ? 1 : 0);
            const wasSilent = field.value[marker] === "!";
            field.setRangeText(wasSilent ? "" : "!", marker, marker + Number(wasSilent), "preserve");
            active.end = field.selectionEnd;
            mode.setAttribute("aria-pressed", String(!wasSilent));
            changingMode = true;
            try { field.dispatchEvent(new Event("input", { bubbles: true })); }
            finally { changingMode = false; }
        });
        document.addEventListener("pointerdown", (event) => {
            if (!popup.contains(event.target)) close();
        }, true);
        document.addEventListener("focusout", (event) => {
            if (event.target === active?.field) close();
        });
        window.addEventListener("resize", position);
        window.addEventListener("omexi:view-changing", close);
        document.addEventListener("scroll", (event) => {
            if (active && event.target.contains(active.field)) position();
        }, true);
        return { close, insert, ...mountSettings(thread) };
    }

    const api = { mount, renderer, excerpt, queryAt };
    if (typeof module === "object" && module.exports) module.exports = api;
    else window.omexiMentions = Object.freeze(api);
})();
