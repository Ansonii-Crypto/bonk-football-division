(() => {
    "use strict";

    const rect = (x, y, w, h) => ({ x, y, w, h });
    const layout = (templateId, positions, styles) => ({
        units: "base",
        baseWidth: 720,
        baseHeight: 150,
        templateId,
        ...positions,
        styles
    });
    const surface = (fillColor, textColor, borderRadius) => ({ fillColor, textColor, borderRadius });
    const frame = (fillColor, borderColor, borderRadius) => ({
        ...surface(fillColor, "", borderRadius),
        hasBorder: true,
        borderColor,
        borderWidth: 2
    });

    window.omexiGroupCardTemplates = Object.freeze([
        {
            id: "builtin-terracotta",
            name: "Terracotta",
            gradient_start: "#F4B58F",
            gradient_end: "#A34D36",
            layout: layout("builtin-terracotta", {
                banner: rect(0, 0, 720, 150),
                icon: rect(30, 34, 82, 82),
                name: rect(132, 42, 338, 36),
                members: rect(132, 86, 148, 24),
                invite: rect(524, 56, 165, 38)
            }, {
                banner: surface("rgba(91, 39, 26, .1)", "", 0),
                icon: frame("#EFB28B", "#FFF1E6", 24),
                name: surface("#FFF1E6", "#5D2B20", 8),
                members: surface("#F7D4BC", "#6C3829", 6),
                invite: surface("#7E3B2B", "#FFF5EC", 12)
            })
        },
        {
            id: "builtin-harbour",
            name: "Harbour",
            gradient_start: "#D9F3EE",
            gradient_end: "#72B7B1",
            layout: layout("builtin-harbour", {
                banner: rect(390, 0, 330, 150),
                icon: rect(29, 29, 68, 68),
                name: rect(115, 32, 250, 36),
                members: rect(115, 79, 123, 27),
                invite: rect(523, 99, 167, 34)
            }, {
                banner: surface("#27717B", "", 0),
                icon: frame("#F4FBF9", "#D8F3EF", 40),
                name: surface("#E4F6F2", "#174C55", 6),
                members: surface("#B5DEDA", "#154853", 10),
                invite: surface("#F0FAF8", "#17505A", 18)
            })
        },
        {
            id: "builtin-after-hours",
            name: "After Hours",
            gradient_start: "#303B70",
            gradient_end: "#161C38",
            layout: layout("builtin-after-hours", {
                banner: rect(0, 0, 720, 94),
                icon: rect(318, 12, 84, 84),
                name: rect(216, 102, 288, 35),
                members: rect(23, 103, 145, 31),
                invite: rect(554, 103, 143, 31)
            }, {
                banner: surface("#3E4C83", "", 0),
                icon: frame("#9EADE9", "#D8DFFD", 32),
                name: surface("#222D57", "#F1F3FF", 7),
                members: surface("#303D6C", "#E4EAFF", 7),
                invite: surface("#ADB9F6", "#1D264E", 9)
            })
        },
        {
            id: "builtin-field-notes",
            name: "Field Notes",
            gradient_start: "#F3EBD6",
            gradient_end: "#C5D2A8",
            layout: layout("builtin-field-notes", {
                banner: rect(0, 0, 188, 150),
                icon: rect(48, 29, 92, 92),
                name: rect(212, 24, 474, 42),
                members: rect(212, 88, 153, 29),
                invite: rect(503, 84, 183, 37)
            }, {
                banner: surface("#627A4E", "", 0),
                icon: frame("#DFE6C9", "#ECF1D7", 18),
                name: surface("#F7F0DD", "#314A2E", 4),
                members: surface("#DFE6C9", "#3B5232", 4),
                invite: surface("#506D41", "#F6F4E7", 4)
            })
        }
    ]);
})();
