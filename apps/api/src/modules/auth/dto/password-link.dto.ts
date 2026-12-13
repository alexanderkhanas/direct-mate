import { ApiProperty } from '@nestjs/swagger';
import { IsEmail, IsString, MaxLength, MinLength } from 'class-validator';

/** A password link's token, from the page's address (`/set-password#t=…`). */
export class PasswordLinkDto {
  @ApiProperty()
  @IsString()
  @MinLength(16)
  @MaxLength(200)
  token!: string;
}

/** The password the owner chose on that page: the same rule as at sign-up. */
export class SetPasswordDto extends PasswordLinkDto {
  @ApiProperty()
  @IsString()
  @MinLength(8)
  @MaxLength(200)
  password!: string;
}

/** «Забули пароль?»: the address the reset email goes to, if it has an account. */
export class PasswordResetDto {
  @ApiProperty({ example: 'owner@store.com' })
  @IsEmail()
  @MaxLength(254)
  email!: string;
}
