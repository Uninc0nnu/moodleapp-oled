#!/bin/bash

if [[ $CORDOVA_PLUGINS == *cordova-plugin-moodleapp* ]]; then
    echo "Building cordova-plugin-moodleapp"

    cd cordova-plugin-moodleapp
    NODE_ENV=production node scripts/build.js
fi
