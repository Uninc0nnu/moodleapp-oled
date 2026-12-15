var exec = require('cordova/exec');

exports.setIcon = function (presetId, success, error) {
    exec(success, error, 'OledIconPlugin', 'setIcon', [presetId]);
};

exports.saveToDownloads = function (filename, content, mimeType, success, error) {
    exec(success, error, 'OledIconPlugin', 'saveToDownloads', [filename, content, mimeType || 'application/json']);
};
