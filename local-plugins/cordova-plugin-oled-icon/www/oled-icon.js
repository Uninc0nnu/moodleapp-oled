var exec = require('cordova/exec');

exports.setIcon = function (presetId, success, error) {
    exec(success, error, 'OledIconPlugin', 'setIcon', [presetId]);
};
