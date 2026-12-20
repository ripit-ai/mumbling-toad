@echo off
rem Runs MumblingToad with the Node beside it, from anywhere.
"%~dp0node.exe" "%~dp0app\dist\cli.js" %*
