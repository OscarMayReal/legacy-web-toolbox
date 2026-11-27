export default {
    plugins: [
        "stylelint-no-unsupported-browser-features"
    ],
    rules: {
        "plugin/no-unsupported-browser-features": [
            true,
            {
                browsers: ["ie 5.5"],
                ignorePartialSupport: false,
                severity: "error"
            }
        ]
    }
};