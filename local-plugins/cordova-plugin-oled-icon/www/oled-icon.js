var exec = require('cordova/exec');

exports.setIcon = function (presetId, success, error) {
    exec(success, error, 'OledIconPlugin', 'setIcon', [presetId]);
};

exports.saveToDownloads = function (filename, content, mimeType, success, error) {
    exec(success, error, 'OledIconPlugin', 'saveToDownloads', [filename, content, mimeType || 'application/json']);
};

exports.updateWidget = function (title, subtitle, slotsJson, configJson, success, error) {
    if (typeof slotsJson === 'function') {
        error = success;
        success = slotsJson;
        slotsJson = '';
        configJson = '';
    } else if (typeof configJson === 'function') {
        error = success;
        success = configJson;
        configJson = '';
    }
    exec(success, error, 'OledIconPlugin', 'updateWidget', [title || '', subtitle || '', slotsJson || '', configJson || '']);
};

exports.consumePendingWidgetTarget = function (success, error) {
    exec(success, error, 'OledIconPlugin', 'consumePendingWidgetTarget', []);
};

exports.getDisplayRefreshRate = function (success, error) {
    exec(success, error, 'OledIconPlugin', 'getDisplayRefreshRate', []);
};
