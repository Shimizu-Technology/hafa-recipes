Pod::Spec.new do |s|
 s.name = 'HafaBabyCare'
 s.version = '1.0.0'
 s.summary = 'Håfa Baby widgets and timer Live Activities'
 s.description = s.summary
 s.author = 'Shimizu Technology'
 s.homepage = 'https://shimizu-technology.com'
 s.license = { :type => 'MIT' }
 s.platforms = { :ios => '17.0' }
 s.source = { :git => '' }
 s.static_framework = true
 s.dependency 'ExpoModulesCore'
 s.frameworks = 'ActivityKit', 'WidgetKit'
 s.swift_version = '5.9'
 s.source_files = '**/*.{h,m,mm,swift}'
end
